"""Background PyTorch training job manager with Pause/Resume/Stop/Restart and SQLite logging."""

from __future__ import annotations

import json
import random
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from fastapi import APIRouter, HTTPException
from PIL import Image
from pydantic import BaseModel
import soundfile as sf
import torch
import torch.nn.functional as F

from ml import BUBBLE_CONTAINERS, EMOTIONS
from ml.dialogue_attributor import CharacterDialogueMatcher, pair_features
from ml.model import (
    BubbleEmotionTransferClassifier,
    DepthwiseSeparableFPNDetector,
    hash_text_features,
)
from ml.train import _encode_targets_to_grid
from ml.voice_emotion_model import ParagraphEmotionAdapter
from ml_studio import ML_SYSTEMS
from ml_studio.config import ensure_storage_layout, load_studio_settings
from ml_studio.datasets import _load_latest_manifest
from ml_studio.db import execute_sql, query_all, utc_now_iso
from ml_studio.models_inspector import SpeakerEmbeddingEncoder

training_router = APIRouter(prefix="/api/studio/training", tags=["training"])

VISION_CLASS_MAP = {
    "panel": 1,
    "character": 2,
    "speech_bubble": 3,
    "dialogue_bubble": 3,
    "thought_bubble": 4,
    "narration_box": 5,
    "emotional_bubble": 5,
    "sfx": 6,
}


class TrainStartRequest(BaseModel):
    ml_system: str
    name: str = ""
    dataset_id: str
    dataset_version: Optional[str] = None
    architecture: str = "default"
    backbone: str = "depthwise_fpn"
    starting_checkpoint: str = ""
    device: str = "cpu"
    input_resolution: int = 256
    batch_size: int = 4
    learning_rate: float = 0.003
    optimizer: str = "AdamW"
    weight_decay: float = 0.0001
    epochs: int = 5
    scheduler: str = "cosine"
    conf_threshold: float = 0.45
    iou_threshold: float = 0.5
    augmentation_enabled: bool = True
    val_frequency: int = 1
    checkpoint_frequency: int = 2
    early_stopping_patience: int = 5
    seed: int = 42
    output_dir: str = ""


class ConfigPresetRequest(BaseModel):
    name: str
    ml_system: str
    config: Dict[str, Any]


@dataclass
class ActiveJobState:
    run_id: str
    ml_system: str
    pause_event: threading.Event = field(default_factory=threading.Event)
    stop_event: threading.Event = field(default_factory=threading.Event)
    thread: Optional[threading.Thread] = None
    current_epoch: int = 0
    total_epochs: int = 1
    current_batch: int = 0
    total_batches: int = 1
    started_monotonic: float = field(default_factory=time.monotonic)


_JOBS_LOCK = threading.Lock()
_ACTIVE_JOBS: Dict[str, ActiveJobState] = {}


def _append_log(log_path: Path, message: str) -> None:
    log_path.parent.mkdir(parents=True, exist_ok=True)
    line = f"[{utc_now_iso()}] {message}\n"
    with log_path.open("a", encoding="utf-8") as f:
        f.write(line)


def _write_metrics_history(metrics_path: Path, payload: Dict[str, Any]) -> None:
    metrics_path.parent.mkdir(parents=True, exist_ok=True)
    metrics_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def _select_device(requested: str) -> torch.device:
    if requested == "cuda" and torch.cuda.is_available():
        return torch.device("cuda")
    if requested == "auto" and torch.cuda.is_available():
        return torch.device("cuda")
    return torch.device("cpu")


def _check_pause_or_stop(job: ActiveJobState, run_id: str, log_path: Path) -> bool:
    if job.stop_event.is_set():
        return True
    if not job.pause_event.is_set():
        execute_sql("UPDATE experiments SET status = 'paused' WHERE id = ?", (run_id,))
        _append_log(log_path, "Training paused by user.")
        while not job.pause_event.is_set():
            if job.stop_event.is_set():
                return True
            time.sleep(0.2)
        execute_sql("UPDATE experiments SET status = 'running' WHERE id = ?", (run_id,))
        _append_log(log_path, "Training resumed.")
    return job.stop_event.is_set()


def _run_vision_training(job: ActiveJobState, req: TrainStartRequest, manifest: Dict[str, Any], out_dir: Path, log_path: Path, metrics_path: Path) -> str:
    device = _select_device(req.device)
    res = max(128, min(512, req.input_resolution))
    items = [it for it in manifest["items"] if it.get("meta", {}).get("mediaType") == "image"]
    train_items = [it for it in items if it.get("split") in ("train", "unassigned")]
    val_items = [it for it in items if it.get("split") == "val"] or train_items[-1:]

    # Build real tensors + annotation targets (strictly requires real annotated boxes!)
    def prepare(subset: List[Dict[str, Any]]) -> List[tuple[torch.Tensor, torch.Tensor, torch.Tensor]]:
        out = []
        for it in subset:
            boxes_ann = it.get("annotations", {}).get("boxes", [])
            if not boxes_ann:
                continue
            fpath = Path(it["absPath"])
            if not fpath.exists():
                continue
            with Image.open(fpath) as im:
                rgb = im.convert("RGB").resize((res, res))
                arr = np.asarray(rgb, dtype=np.float32) / 255.0
                tensor = torch.from_numpy(arr).permute(2, 0, 1).contiguous()
            xyxy = []
            cls_ids = []
            for b in boxes_ann:
                x0 = max(0.0, min(0.98, float(b["x"])))
                y0 = max(0.0, min(0.98, float(b["y"])))
                x1 = max(x0 + 0.01, min(1.0, x0 + float(b["w"])))
                y1 = max(y0 + 0.01, min(1.0, y0 + float(b["h"])))
                xyxy.append([x0, y0, x1, y1])
                cls_ids.append(VISION_CLASS_MAP.get(str(b.get("label", "panel")), 1))
            if xyxy:
                out.append((tensor, torch.tensor(xyxy, dtype=torch.float32), torch.tensor(cls_ids, dtype=torch.long)))
        return out

    train_data = prepare(train_items)
    val_data = prepare(val_items)
    if not train_data:
        raise ValueError("Selected dataset has 0 annotated bounding boxes in train/unassigned split. Annotate images first in Dataset Manager.")

    model = DepthwiseSeparableFPNDetector().to(device)
    if req.starting_checkpoint and Path(req.starting_checkpoint).exists():
        state = torch.load(req.starting_checkpoint, map_location=device, weights_only=True)
        model.load_state_dict(state.get("state_dict", state))
        _append_log(log_path, f"Loaded starting checkpoint: {req.starting_checkpoint}")

    opt = (
        torch.optim.SGD(model.parameters(), lr=req.learning_rate, momentum=0.9, weight_decay=req.weight_decay)
        if req.optimizer.lower() == "sgd"
        else torch.optim.AdamW(model.parameters(), lr=req.learning_rate, weight_decay=req.weight_decay)
    )
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, req.epochs)) if req.scheduler == "cosine" else None

    history: List[Dict[str, Any]] = []
    ckpt_path = out_dir / "best_model.pt"
    best_val = float("inf")
    patience = 0

    for epoch in range(1, req.epochs + 1):
        if _check_pause_or_stop(job, job.run_id, log_path):
            break
        job.current_epoch = epoch
        job.total_batches = len(train_data)
        model.train()
        train_loss_sum = 0.0

        for b_idx, (img_t, b_t, l_t) in enumerate(train_data, start=1):
            if _check_pause_or_stop(job, job.run_id, log_path):
                break
            job.current_batch = b_idx
            opt.zero_grad()
            pred = model(img_t.unsqueeze(0).to(device))[0]
            obj_t, box_t, cls_t = _encode_targets_to_grid(b_t, l_t, model.grid_size)
            obj_t, box_t, cls_t = obj_t.to(device), box_t.to(device), cls_t.to(device)

            obj_loss = F.binary_cross_entropy_with_logits(pred[0], obj_t)
            pos = obj_t > 0.5
            box_loss = F.smooth_l1_loss(torch.sigmoid(pred[1:5])[:, pos], box_t[:, pos]) if pos.any() else pred.sum() * 0.0
            cls_loss = F.cross_entropy(pred[5:, pos].permute(1, 0), cls_t[pos]) if pos.any() else pred.sum() * 0.0
            loss = obj_loss + 2.0 * box_loss + cls_loss
            loss.backward()
            opt.step()
            train_loss_sum += float(loss.item())

        if sched:
            sched.step()

        train_loss = round(train_loss_sum / max(1, len(train_data)), 4)

        # Real validation loss pass
        model.eval()
        val_loss_sum = 0.0
        with torch.no_grad():
            for img_t, b_t, l_t in val_data:
                pred = model(img_t.unsqueeze(0).to(device))[0]
                obj_t, box_t, cls_t = _encode_targets_to_grid(b_t, l_t, model.grid_size)
                obj_t, box_t, cls_t = obj_t.to(device), box_t.to(device), cls_t.to(device)
                obj_l = F.binary_cross_entropy_with_logits(pred[0], obj_t)
                pos = obj_t > 0.5
                box_l = F.smooth_l1_loss(torch.sigmoid(pred[1:5])[:, pos], box_t[:, pos]) if pos.any() else pred.sum() * 0.0
                val_loss_sum += float((obj_l + box_l).item())
        val_loss = round(val_loss_sum / max(1, len(val_data)), 4)
        lr_now = round(float(opt.param_groups[0]["lr"]), 6)

        row = {"epoch": epoch, "trainLoss": train_loss, "valLoss": val_loss, "lr": lr_now}
        history.append(row)
        elapsed = round(time.monotonic() - job.started_monotonic, 2)
        summary = {"history": history, "latest": row, "epoch": epoch, "totalEpochs": req.epochs}
        _write_metrics_history(metrics_path, summary)
        execute_sql("UPDATE experiments SET metrics_json = ?, duration_sec = ? WHERE id = ?", (json.dumps(summary), elapsed, job.run_id))
        _append_log(log_path, f"Epoch {epoch}/{req.epochs} train_loss={train_loss} val_loss={val_loss} lr={lr_now}")

        if epoch % max(1, req.checkpoint_frequency) == 0 or val_loss <= best_val:
            if val_loss <= best_val:
                best_val = val_loss
                patience = 0
            torch.save({"state_dict": model.state_dict(), "epoch": epoch, "val_loss": val_loss}, ckpt_path)
        else:
            patience += 1
            if req.early_stopping_patience > 0 and patience >= req.early_stopping_patience:
                _append_log(log_path, f"Early stopping triggered at epoch {epoch}")
                break

    if not ckpt_path.exists():
        torch.save({"state_dict": model.state_dict()}, ckpt_path)
    return str(ckpt_path)


def _run_dialogue_training(job: ActiveJobState, req: TrainStartRequest, manifest: Dict[str, Any], out_dir: Path, log_path: Path, metrics_path: Path) -> str:
    items = manifest["items"]
    rows: List[tuple[str, str, str]] = []
    for it in items:
        for b in it.get("annotations", {}).get("bubbles", []):
            txt = (b.get("correctedText") or b.get("ocrText") or "").strip()
            if txt:
                rows.append((txt, b.get("bubbleType", "speech"), b.get("textEmotion", "neutral")))
    if not rows:
        raise ValueError("Selected dataset has 0 annotated dialogue bubbles with text. Annotate dialogue entries first.")

    clf = BubbleEmotionTransferClassifier()
    opt = torch.optim.AdamW([p for p in clf.parameters() if p.requires_grad], lr=req.learning_rate, weight_decay=req.weight_decay)

    c_map = {"speech": 0, "word": 0, "thought": 1, "narration": 2, "emotional": 2, "sfx": 3}
    e_map = {e: i for i, e in enumerate(EMOTIONS)}

    xs = torch.stack([hash_text_features(t) for t, _, _ in rows])
    yc = torch.tensor([c_map.get(c, 0) for _, c, _ in rows], dtype=torch.long)
    ye = torch.tensor([e_map.get(e, 0) for _, _, e in rows], dtype=torch.long)

    split_idx = max(1, int(len(rows) * 0.8))
    x_tr, y_tr_c, y_tr_e = xs[:split_idx], yc[:split_idx], ye[:split_idx]
    x_val, y_val_c, y_val_e = (xs[split_idx:], yc[split_idx:], ye[split_idx:]) if split_idx < len(rows) else (xs, yc, ye)

    history: List[Dict[str, Any]] = []
    ckpt_path = out_dir / "dialogue_emotion.pt"
    for epoch in range(1, req.epochs + 1):
        if _check_pause_or_stop(job, job.run_id, log_path):
            break
        job.current_epoch = epoch
        clf.train()
        opt.zero_grad()
        lc, le = clf(x_tr)
        loss = F.cross_entropy(lc, y_tr_c) + F.cross_entropy(le, y_tr_e)
        loss.backward()
        opt.step()

        clf.eval()
        with torch.no_grad():
            vlc, vle = clf(x_val)
            v_loss = F.cross_entropy(vlc, y_val_c) + F.cross_entropy(vle, y_val_e)
            acc = float((torch.argmax(vle, dim=-1) == y_val_e).float().mean().item())

        row = {"epoch": epoch, "trainLoss": round(float(loss.item()), 4), "valLoss": round(float(v_loss.item()), 4), "valAcc": round(acc, 3), "lr": req.learning_rate}
        history.append(row)
        summary = {"history": history, "latest": row, "epoch": epoch, "totalEpochs": req.epochs}
        _write_metrics_history(metrics_path, summary)
        execute_sql("UPDATE experiments SET metrics_json = ?, duration_sec = ? WHERE id = ?", (json.dumps(summary), round(time.monotonic() - job.started_monotonic, 2), job.run_id))
        _append_log(log_path, f"Epoch {epoch}/{req.epochs} train_loss={row['trainLoss']} val_acc={row['valAcc']}")

    torch.save({"state_dict": clf.state_dict()}, ckpt_path)
    return str(ckpt_path)


def _run_voice_training(job: ActiveJobState, req: TrainStartRequest, manifest: Dict[str, Any], out_dir: Path, log_path: Path, metrics_path: Path) -> str:
    items = [it for it in manifest["items"] if it.get("meta", {}).get("mediaType") == "audio"]
    if not items:
        raise ValueError("Selected dataset contains 0 readable WAV/FLAC audio files.")

    feats_list: List[List[float]] = []
    labels_list: List[int] = []
    e_map = {e: i for i, e in enumerate(EMOTIONS)}

    for it in items:
        fpath = Path(it["absPath"])
        if not fpath.exists():
            continue
        data, sr = sf.read(str(fpath), always_2d=False)
        mono = data if data.ndim == 1 else np.mean(data, axis=1)
        rms = float(np.sqrt(np.mean(np.square(mono)))) if len(mono) else 0.0
        zc = float(np.mean(np.abs(np.diff(np.signbit(mono).astype(np.float32))))) if len(mono) > 1 else 0.0
        peak = float(np.max(np.abs(mono))) if len(mono) else 1e-4
        dur = min(1.0, len(mono) / max(1, sr * 10.0))
        feats_list.append([min(1.0, rms * 3.0), min(1.0, zc * 5.0), 0.5, 0.5, dur, min(1.0, rms / max(1e-4, peak))])
        emo = str(it.get("annotations", {}).get("emotion", "neutral"))
        labels_list.append(e_map.get(emo, 0))

    if not feats_list:
        raise ValueError("Unable to extract acoustic features from audio dataset.")

    x = torch.tensor(feats_list, dtype=torch.float32)
    y = torch.tensor(labels_list, dtype=torch.long)

    adapter = ParagraphEmotionAdapter()
    opt = torch.optim.AdamW(adapter.parameters(), lr=req.learning_rate, weight_decay=req.weight_decay)

    history: List[Dict[str, Any]] = []
    ckpt_path = out_dir / "voice_adapter.pt"
    for epoch in range(1, req.epochs + 1):
        if _check_pause_or_stop(job, job.run_id, log_path):
            break
        job.current_epoch = epoch
        adapter.train()
        opt.zero_grad()
        logits = adapter.forward_classify(x)
        loss = F.cross_entropy(logits, y)
        loss.backward()
        opt.step()

        acc = float((torch.argmax(logits, dim=-1) == y).float().mean().item())
        row = {"epoch": epoch, "trainLoss": round(float(loss.item()), 4), "valLoss": round(float(loss.item()), 4), "emotionAcc": round(acc, 3), "lr": req.learning_rate}
        history.append(row)
        summary = {"history": history, "latest": row, "epoch": epoch, "totalEpochs": req.epochs}
        _write_metrics_history(metrics_path, summary)
        execute_sql("UPDATE experiments SET metrics_json = ?, duration_sec = ? WHERE id = ?", (json.dumps(summary), round(time.monotonic() - job.started_monotonic, 2), job.run_id))
        _append_log(log_path, f"Epoch {epoch}/{req.epochs} loss={row['trainLoss']} acc={row['emotionAcc']}")

    torch.save({"state_dict": adapter.state_dict()}, ckpt_path)
    return str(ckpt_path)


def _execute_training_thread(job: ActiveJobState, req: TrainStartRequest, manifest: Dict[str, Any], out_dir: Path, log_path: Path, metrics_path: Path) -> None:
    try:
        random.seed(req.seed)
        np.random.seed(req.seed)
        torch.manual_seed(req.seed)
        _append_log(log_path, f"Started run {job.run_id} ({req.ml_system}) seed={req.seed} device={req.device}")

        if req.ml_system == "comic_understanding":
            ckpt_path = _run_vision_training(job, req, manifest, out_dir, log_path, metrics_path)
        elif req.ml_system == "dialogue_attribution":
            ckpt_path = _run_dialogue_training(job, req, manifest, out_dir, log_path, metrics_path)
        else:
            ckpt_path = _run_voice_training(job, req, manifest, out_dir, log_path, metrics_path)

        final_status = "stopped" if job.stop_event.is_set() else "completed"
        elapsed = round(time.monotonic() - job.started_monotonic, 2)
        execute_sql(
            "UPDATE experiments SET status = ?, checkpoint_path = ?, duration_sec = ? WHERE id = ?",
            (final_status, ckpt_path, elapsed, job.run_id),
        )
        _append_log(log_path, f"Run finished with status={final_status} checkpoint={ckpt_path}")
    except Exception as exc:
        elapsed = round(time.monotonic() - job.started_monotonic, 2)
        _append_log(log_path, f"FAILED: {exc}")
        execute_sql(
            "UPDATE experiments SET status = 'failed', notes = ?, duration_sec = ? WHERE id = ?",
            (str(exc), elapsed, job.run_id),
        )


@training_router.post("/start")
def start_training(req: TrainStartRequest) -> Dict[str, Any]:
    if req.ml_system not in ML_SYSTEMS:
        raise HTTPException(400, f"Invalid ml_system: {req.ml_system}")

    cfg = load_studio_settings()
    with _JOBS_LOCK:
        running = [j for j in _ACTIVE_JOBS.values() if j.thread and j.thread.is_alive()]
        if len(running) >= cfg.max_concurrent_jobs:
            raise HTTPException(
                429,
                f"Concurrency limit reached ({len(running)}/{cfg.max_concurrent_jobs} active jobs). Stop or wait for active run.",
            )

    ver, manifest = _load_latest_manifest(req.dataset_id, req.dataset_version)
    run_id = f"run-{uuid.uuid4().hex[:8]}"
    dirs = ensure_storage_layout(Path(cfg.storage_root))
    out_dir = Path(req.output_dir) if req.output_dir.strip() else (dirs["checkpoints"] / run_id)
    out_dir.mkdir(parents=True, exist_ok=True)
    log_path = dirs["logs"] / f"{run_id}.log"
    metrics_path = dirs["runs"] / run_id / "metrics.json"

    exp_name = req.name.strip() or f"{req.ml_system}_{ver['version']}_{run_id[-4:]}"
    execute_sql(
        """
        INSERT INTO experiments (
            id, ml_system, name, architecture, dataset_id, dataset_version,
            hyperparams_json, metrics_json, checkpoint_path, log_path, device, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '{}', '', ?, ?, 'running', ?)
        """,
        (
            run_id,
            req.ml_system,
            exp_name,
            req.architecture,
            req.dataset_id,
            ver["version"],
            req.model_dump_json(),
            str(log_path),
            str(_select_device(req.device)),
            utc_now_iso(),
        ),
    )

    job = ActiveJobState(run_id=run_id, ml_system=req.ml_system, total_epochs=req.epochs)
    job.pause_event.set()
    th = threading.Thread(
        target=_execute_training_thread,
        args=(job, req, manifest, out_dir, log_path, metrics_path),
        daemon=True,
    )
    job.thread = th
    with _JOBS_LOCK:
        _ACTIVE_JOBS[run_id] = job
    th.start()

    return {"runId": run_id, "status": "running", "logPath": str(log_path)}


@training_router.post("/runs/{run_id}/pause")
def pause_run(run_id: str) -> Dict[str, Any]:
    job = _ACTIVE_JOBS.get(run_id)
    if not job:
        raise HTTPException(404, "Active run not found")
    job.pause_event.clear()
    return {"runId": run_id, "status": "pausing"}


@training_router.post("/runs/{run_id}/resume")
def resume_run(run_id: str) -> Dict[str, Any]:
    job = _ACTIVE_JOBS.get(run_id)
    if not job:
        raise HTTPException(404, "Active run not found")
    job.pause_event.set()
    return {"runId": run_id, "status": "running"}


@training_router.post("/runs/{run_id}/stop")
def stop_run(run_id: str) -> Dict[str, Any]:
    job = _ACTIVE_JOBS.get(run_id)
    if not job:
        raise HTTPException(404, "Active run not found")
    job.stop_event.set()
    job.pause_event.set()
    return {"runId": run_id, "status": "stopping"}


@training_router.post("/runs/{run_id}/restart")
def restart_run(run_id: str) -> Dict[str, Any]:
    rows = query_all("SELECT hyperparams_json FROM experiments WHERE id = ?", (run_id,))
    if not rows:
        raise HTTPException(404, "Experiment not found")
    params = json.loads(rows[0]["hyperparams_json"])
    return start_training(TrainStartRequest(**params))


@training_router.get("/runs")
def list_runs(ml_system: Optional[str] = None) -> Dict[str, Any]:
    if ml_system:
        rows = query_all("SELECT * FROM experiments WHERE ml_system = ? ORDER BY rowid DESC", (ml_system,))
    else:
        rows = query_all("SELECT * FROM experiments ORDER BY rowid DESC")
    return {"runs": rows}


@training_router.get("/runs/{run_id}")
def get_run_detail(run_id: str) -> Dict[str, Any]:
    rows = query_all("SELECT * FROM experiments WHERE id = ?", (run_id,))
    if not rows:
        raise HTTPException(404, "Run not found")
    run = rows[0]
    log_text = ""
    if run.get("log_path") and Path(run["log_path"]).exists():
        log_text = Path(run["log_path"]).read_text(encoding="utf-8")
    job = _ACTIVE_JOBS.get(run_id)
    progress = {
        "currentEpoch": job.current_epoch if job else 0,
        "totalEpochs": job.total_epochs if job else 0,
        "currentBatch": job.current_batch if job else 0,
        "totalBatches": job.total_batches if job else 0,
    }
    return {"run": run, "logs": log_text, "progress": progress}


@training_router.post("/presets")
def save_preset(req: ConfigPresetRequest) -> Dict[str, Any]:
    cfg = load_studio_settings()
    dirs = ensure_storage_layout(Path(cfg.storage_root))
    preset_dir = dirs["runs"] / "configs"
    preset_dir.mkdir(parents=True, exist_ok=True)
    safe_name = "".join(c for c in req.name if c.isalnum() or c in "-_") or "preset"
    path = preset_dir / f"{req.ml_system}_{safe_name}.json"
    path.write_text(json.dumps({"name": req.name, "ml_system": req.ml_system, "config": req.config}, indent=2), encoding="utf-8")
    return {"savedPath": str(path)}


@training_router.get("/presets/{ml_system}")
def list_presets(ml_system: str) -> Dict[str, Any]:
    cfg = load_studio_settings()
    preset_dir = ensure_storage_layout(Path(cfg.storage_root))["runs"] / "configs"
    presets = []
    for f in sorted(preset_dir.glob(f"{ml_system}_*.json")):
        try:
            presets.append(json.loads(f.read_text(encoding="utf-8")))
        except Exception:
            pass
    return {"presets": presets}
