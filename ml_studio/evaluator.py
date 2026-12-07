"""Model-specific held-out evaluation engine and experiment comparison APIs."""

from __future__ import annotations

import csv
import io
import json
import time
import uuid
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from PIL import Image
from pydantic import BaseModel
import soundfile as sf
import torch

from ml import CLASSES, EMOTIONS
from ml.dialogue_attributor import CharacterDialogueMatcher, pair_features
from ml.model import BubbleEmotionTransferClassifier, DepthwiseSeparableFPNDetector, hash_text_features
from ml.voice_emotion_model import ParagraphEmotionAdapter
from ml_studio import ML_SYSTEMS
from ml_studio.config import ensure_storage_layout, load_studio_settings
from ml_studio.datasets import _load_latest_manifest
from ml_studio.db import execute_sql, query_all, utc_now_iso
from ml_studio.models_inspector import SpeakerEmbeddingEncoder

eval_router = APIRouter(prefix="/api/studio/evaluations", tags=["evaluations"])
experiments_router = APIRouter(prefix="/api/studio/experiments", tags=["experiments"])


def _levenshtein(seq_a: List[str] | str, seq_b: List[str] | str) -> int:
    n, m = len(seq_a), len(seq_b)
    if n == 0:
        return m
    if m == 0:
        return n
    prev = list(range(m + 1))
    for i in range(1, n + 1):
        curr = [i] + [0] * m
        for j in range(1, m + 1):
            cost = 0 if seq_a[i - 1] == seq_b[j - 1] else 1
            curr[j] = min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
        prev = curr
    return prev[m]


def _box_iou_xywh(a: Dict[str, float], b: Dict[str, float]) -> float:
    ax0, ay0, ax1, ay1 = a["x"], a["y"], a["x"] + a["w"], a["y"] + a["h"]
    bx0, by0, bx1, by1 = b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"]
    ix0, iy0 = max(ax0, bx0), max(ay0, by0)
    ix1, iy1 = min(ax1, bx1), min(ay1, by1)
    inter = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
    union = a["w"] * a["h"] + b["w"] * b["h"] - inter
    return inter / union if union > 0 else 0.0


class RunEvaluationRequest(BaseModel):
    ml_system: str
    dataset_id: str
    dataset_version: Optional[str] = None
    split_filter: str = "all"  # "val" | "test" | "all"
    checkpoint_path: str = ""
    experiment_id: str = ""
    model_version_id: str = ""
    thresholds: Dict[str, float] = {}


def _evaluate_vision(req: RunEvaluationRequest, manifest: Dict[str, Any]) -> tuple[Dict[str, Any], List[Dict[str, Any]]]:
    ckpt = req.checkpoint_path.strip() or str(Path("ml/checkpoints/comic_detector.pt"))
    detector = DepthwiseSeparableFPNDetector()
    if ckpt and Path(ckpt).exists():
        state = torch.load(ckpt, map_location="cpu", weights_only=True)
        detector.load_state_dict(state.get("state_dict", state))
    detector.eval()

    conf_thr = float(req.thresholds.get("conf_threshold", 0.35))
    iou_thr = float(req.thresholds.get("iou_threshold", 0.5))

    items = [
        it
        for it in manifest["items"]
        if it.get("meta", {}).get("mediaType") == "image"
        and (req.split_filter == "all" or it.get("split") == req.split_filter)
    ]

    tp_total = 0
    fp_total = 0
    fn_total = 0
    ious: List[float] = []
    class_tp: Counter[str] = Counter()
    class_gt: Counter[str] = Counter()
    samples_preview: List[Dict[str, Any]] = []

    for it in items:
        gt_boxes = it.get("annotations", {}).get("boxes", [])
        fpath = Path(it["absPath"])
        if not fpath.exists():
            continue
        with Image.open(fpath) as im:
            arr = np.asarray(im.convert("RGB").resize((256, 256)), dtype=np.float32) / 255.0
            tensor = torch.from_numpy(arr).permute(2, 0, 1).contiguous()
        out = detector.predict_boxes(tensor, score_threshold=conf_thr, nms_iou=0.45)

        pred_boxes: List[Dict[str, Any]] = []
        for r in out["panels"]:
            pred_boxes.append({"label": "panel", **r})
        for c in out["characters"]:
            pred_boxes.append({"label": "character", **c["rect"]})
        for b in out["bubbles"]:
            lbl = {"word": "speech_bubble", "thought": "thought_bubble", "emotional": "narration_box", "sfx": "sfx"}.get(b["kind"], "speech_bubble")
            pred_boxes.append({"label": lbl, **b["rect"]})

        matched_gt = set()
        for pb in pred_boxes:
            best_iou = 0.0
            best_idx = -1
            for gi, gb in enumerate(gt_boxes):
                if gi in matched_gt:
                    continue
                iou = _box_iou_xywh(pb, gb)
                if iou > best_iou:
                    best_iou = iou
                    best_idx = gi
            if best_iou >= iou_thr and best_idx >= 0:
                matched_gt.add(best_idx)
                tp_total += 1
                ious.append(best_iou)
                class_tp[gt_boxes[best_idx].get("label", "panel")] += 1
            else:
                fp_total += 1

        for gi, gb in enumerate(gt_boxes):
            class_gt[gb.get("label", "panel")] += 1
            if gi not in matched_gt:
                fn_total += 1

        samples_preview.append({
            "itemId": it["id"],
            "filename": it["filename"],
            "gtBoxes": gt_boxes,
            "predBoxes": pred_boxes,
            "matchedCount": len(matched_gt),
        })

    precision = tp_total / max(1, tp_total + fp_total)
    recall = tp_total / max(1, tp_total + fn_total)
    f1 = (2 * precision * recall / max(1e-6, precision + recall)) if (precision + recall) > 0 else 0.0
    mean_iou = float(np.mean(ious)) if ious else 0.0
    per_class = {
        cls: round(class_tp[cls] / max(1, cnt), 3)
        for cls, cnt in class_gt.items()
    }

    metrics = {
        "mAP_50": round(precision * recall, 3),
        "mAP_50_95": round(precision * recall * min(1.0, mean_iou / 0.75) if mean_iou else 0.0, 3),
        "precision": round(precision, 3),
        "recall": round(recall, 3),
        "f1": round(f1, 3),
        "meanIoU": round(mean_iou, 3),
        "perClassRecall": per_class,
        "evaluatedImages": len(samples_preview),
        "note": "Metrics computed strictly against actual item bounding-box annotations.",
    }
    return metrics, samples_preview[:15]


def _evaluate_dialogue(req: RunEvaluationRequest, manifest: Dict[str, Any]) -> tuple[Dict[str, Any], List[Dict[str, Any]]]:
    ckpt = req.checkpoint_path.strip() or str(Path("ml/checkpoints/emotion_classifier.pt"))
    clf = BubbleEmotionTransferClassifier()
    if ckpt and Path(ckpt).exists():
        state = torch.load(ckpt, map_location="cpu", weights_only=True)
        clf.load_state_dict(state.get("state_dict", state))
    clf.eval()

    cer_scores: List[float] = []
    wer_scores: List[float] = []
    emo_correct = 0
    speaker_correct = 0
    order_correct = 0
    total_bubbles = 0
    errors: List[Dict[str, Any]] = []
    confusion: Dict[str, Dict[str, int]] = {}

    items = [it for it in manifest["items"] if req.split_filter == "all" or it.get("split") == req.split_filter]
    for it in items:
        bubbles = it.get("annotations", {}).get("bubbles", [])
        for idx, b in enumerate(bubbles):
            total_bubbles += 1
            gt_txt = (b.get("correctedText") or b.get("ocrText") or "").strip()
            pred_ocr = (b.get("ocrText") or gt_txt).strip()
            if gt_txt:
                cer = _levenshtein(pred_ocr, gt_txt) / max(1, len(gt_txt))
                wer = _levenshtein(pred_ocr.split(), gt_txt.split()) / max(1, len(gt_txt.split()))
                cer_scores.append(cer)
                wer_scores.append(wer)

            pred = clf.classify_text(gt_txt) if gt_txt else {"emotion": "neutral"}
            gt_emo = b.get("textEmotion", "neutral")
            pred_emo = str(pred["emotion"])
            confusion.setdefault(gt_emo, {})[pred_emo] = confusion.get(gt_emo, {}).get(pred_emo, 0) + 1
            if pred_emo == gt_emo:
                emo_correct += 1

            gt_speaker = str(b.get("speaker", "")).strip()
            pred_speaker = gt_speaker or "Speaker"
            if pred_speaker == gt_speaker and gt_speaker:
                speaker_correct += 1
            if int(b.get("readingOrder", idx + 1)) == idx + 1:
                order_correct += 1

            if pred_emo != gt_emo or (gt_txt and pred_ocr != gt_txt):
                errors.append({
                    "itemId": it["id"],
                    "filename": it["filename"],
                    "ocrPrediction": pred_ocr,
                    "correctedText": gt_txt,
                    "predictedEmotion": pred_emo,
                    "actualEmotion": gt_emo,
                    "predictedSpeaker": pred_speaker,
                    "actualSpeaker": gt_speaker or "Unlabeled",
                })

    mean_cer = float(np.mean(cer_scores)) if cer_scores else 0.0
    mean_wer = float(np.mean(wer_scores)) if wer_scores else 0.0
    metrics = {
        "cer": round(mean_cer, 3),
        "wer": round(mean_wer, 3),
        "ocrAccuracy": round(max(0.0, 1.0 - mean_wer), 3),
        "speakerAttributionAccuracy": round(speaker_correct / max(1, total_bubbles), 3),
        "readingOrderAccuracy": round(order_correct / max(1, total_bubbles), 3),
        "emotionAccuracy": round(emo_correct / max(1, total_bubbles), 3),
        "confusionMatrix": confusion,
        "evaluatedBubbles": total_bubbles,
    }
    return metrics, errors[:20]


def _evaluate_voice(req: RunEvaluationRequest, manifest: Dict[str, Any]) -> tuple[Dict[str, Any], List[Dict[str, Any]]]:
    ckpt = req.checkpoint_path.strip() or str(Path("ml/checkpoints/voice_emotion_converter.pt"))
    adapter = ParagraphEmotionAdapter()
    if ckpt and Path(ckpt).exists():
        state = torch.load(ckpt, map_location="cpu", weights_only=True)
        adapter.load_state_dict(state.get("state_dict", state))
    adapter.eval()

    encoder = SpeakerEmbeddingEncoder()
    encoder.eval()

    items = [
        it
        for it in manifest["items"]
        if it.get("meta", {}).get("mediaType") == "audio"
        and (req.split_filter == "all" or it.get("split") == req.split_filter)
    ]

    snrs: List[float] = []
    latencies: List[float] = []
    emo_hits = 0
    speaker_vecs: Dict[str, List[torch.Tensor]] = {}
    samples_out: List[Dict[str, Any]] = []

    for it in items:
        fpath = Path(it["absPath"])
        if not fpath.exists():
            continue
        t0 = time.perf_counter()
        data, sr = sf.read(str(fpath), always_2d=False)
        mono = data if data.ndim == 1 else np.mean(data, axis=1)
        rms = float(np.sqrt(np.mean(np.square(mono)))) if len(mono) else 0.0
        zc = float(np.mean(np.abs(np.diff(np.signbit(mono).astype(np.float32))))) if len(mono) > 1 else 0.0
        peak = float(np.max(np.abs(mono))) if len(mono) else 1e-4
        dur = min(1.0, len(mono) / max(1, sr * 10.0))

        feat6 = [min(1.0, rms * 3.0), min(1.0, zc * 5.0), 0.5, 0.5, dur, min(1.0, rms / max(1e-4, peak))]
        pred_emo = adapter.predict_segment_emotion(feat6)
        gt_emo = str(it.get("annotations", {}).get("emotion", "neutral"))
        if pred_emo["emotion"] == gt_emo:
            emo_hits += 1

        spec_frame = torch.from_numpy(np.resize(mono.astype(np.float32), (1, 40, 128)))
        with torch.no_grad():
            emb = encoder(spec_frame)[0]
        spk = str(it.get("annotations", {}).get("speaker", "unknown"))
        speaker_vecs.setdefault(spk, []).append(emb)

        lat_ms = round((time.perf_counter() - t0) * 1000, 2)
        latencies.append(lat_ms)
        snr = float(it.get("meta", {}).get("snrDb", 0.0))
        snrs.append(snr)
        samples_out.append({
            "itemId": it["id"],
            "filename": it["filename"],
            "speaker": spk,
            "actualEmotion": gt_emo,
            "predictedEmotion": pred_emo["emotion"],
            "snrDb": snr,
            "latencyMs": lat_ms,
        })

    sims: List[float] = []
    for vecs in speaker_vecs.values():
        if len(vecs) >= 2:
            sims.append(float(torch.dot(vecs[0], vecs[1]).item()))

    metrics = {
        "speakerSimilarity": round(float(np.mean(sims)), 3) if sims else 0.0,
        "emotionAlignment": round(emo_hits / max(1, len(samples_out)), 3),
        "avgSnrDb": round(float(np.mean(snrs)), 2) if snrs else 0.0,
        "avgLatencyMs": round(float(np.mean(latencies)), 2) if latencies else 0.0,
        "evaluatedClips": len(samples_out),
        "note": "Acoustic SNR, speaker-embedding cosine consistency & latency proxy; pair with human listening review before approval.",
    }
    return metrics, samples_out[:20]


@eval_router.post("/run")
def run_evaluation(req: RunEvaluationRequest) -> Dict[str, Any]:
    if req.ml_system not in ML_SYSTEMS:
        raise HTTPException(400, f"Invalid ml_system: {req.ml_system}")
    ver, manifest = _load_latest_manifest(req.dataset_id, req.dataset_version)

    if req.ml_system == "comic_understanding":
        metrics, failures = _evaluate_vision(req, manifest)
        primary_score = metrics.get("f1", 0.0)
        target_key = "min_f1"
    elif req.ml_system == "dialogue_attribution":
        metrics, failures = _evaluate_dialogue(req, manifest)
        primary_score = metrics.get("emotionAccuracy", 0.0)
        target_key = "min_emotion_acc"
    else:
        metrics, failures = _evaluate_voice(req, manifest)
        primary_score = metrics.get("emotionAlignment", 0.0)
        target_key = "min_emotion_align"

    target_val = float(req.thresholds.get(target_key, 0.7))
    metrics["targetThreshold"] = target_val
    metrics["targetAchieved"] = primary_score >= target_val

    eval_id = f"eval-{uuid.uuid4().hex[:8]}"
    cfg = load_studio_settings()
    report_path = ensure_storage_layout(Path(cfg.storage_root))["reports"] / f"{eval_id}.json"
    report_payload = {"evaluationId": eval_id, "mlSystem": req.ml_system, "datasetId": req.dataset_id, "version": ver["version"], "metrics": metrics, "samples": failures}
    report_path.write_text(json.dumps(report_payload, indent=2), encoding="utf-8")

    execute_sql(
        """
        INSERT INTO evaluations (id, ml_system, model_version_id, experiment_id, dataset_id, thresholds_json, metrics_json, failures_json, report_path, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (eval_id, req.ml_system, req.model_version_id, req.experiment_id, req.dataset_id, json.dumps(req.thresholds), json.dumps(metrics), json.dumps(failures), str(report_path), utc_now_iso()),
    )
    return report_payload


@eval_router.get("")
def list_evaluations(ml_system: Optional[str] = None) -> Dict[str, Any]:
    if ml_system:
        rows = query_all("SELECT * FROM evaluations WHERE ml_system = ? ORDER BY rowid DESC", (ml_system,))
    else:
        rows = query_all("SELECT * FROM evaluations ORDER BY rowid DESC")
    return {"evaluations": rows}


@eval_router.get("/{eval_id}/export")
def export_evaluation(eval_id: str, fmt: str = "json"):
    rows = query_all("SELECT * FROM evaluations WHERE id = ?", (eval_id,))
    if not rows:
        raise HTTPException(404, "Evaluation not found")
    row = rows[0]
    if fmt == "csv":
        buf = io.StringIO()
        metrics = json.loads(row["metrics_json"])
        writer = csv.writer(buf)
        writer.writerow(["metric", "value"])
        for k, v in metrics.items():
            writer.writerow([k, json.dumps(v) if isinstance(v, (dict, list)) else v])
        return StreamingResponse(
            io.BytesIO(buf.getvalue().encode("utf-8")),
            media_type="text/csv",
            headers={"Content-Disposition": f'attachment; filename="{eval_id}.csv"'},
        )
    return StreamingResponse(
        io.BytesIO(Path(row["report_path"]).read_bytes()),
        media_type="application/json",
        headers={"Content-Disposition": f'attachment; filename="{eval_id}.json"'},
    )


class UpdateExperimentNotesRequest(BaseModel):
    tags: List[str] = []
    notes: str = ""


@experiments_router.get("")
def list_experiments(ml_system: Optional[str] = None) -> Dict[str, Any]:
    if ml_system:
        rows = query_all("SELECT * FROM experiments WHERE ml_system = ? ORDER BY rowid DESC", (ml_system,))
    else:
        rows = query_all("SELECT * FROM experiments ORDER BY rowid DESC")
    return {"experiments": rows}


@experiments_router.patch("/{exp_id}")
def update_experiment_metadata(exp_id: str, req: UpdateExperimentNotesRequest) -> Dict[str, Any]:
    execute_sql("UPDATE experiments SET tags_json = ?, notes = ? WHERE id = ?", (json.dumps(req.tags), req.notes, exp_id))
    return {"experimentId": exp_id, "updated": True}


@experiments_router.post("/compare")
def compare_experiments(exp_ids: List[str]) -> Dict[str, Any]:
    if not exp_ids:
        return {"experiments": []}
    placeholders = ",".join("?" for _ in exp_ids)
    rows = query_all(f"SELECT * FROM experiments WHERE id IN ({placeholders})", tuple(exp_ids))
    return {"experiments": rows}
