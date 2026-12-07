"""AI Engineering Agent: real workspace, evaluation, leakage & log diagnostics with diff proposals & rollback."""

from __future__ import annotations

import difflib
import json
import uuid
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
import httpx
from pydantic import BaseModel

from ml_studio.code_ops import _resolve_safe_path
from ml_studio.config import PROJECT_ROOT, load_studio_settings
from ml_studio.datasets import _load_latest_manifest
from ml_studio.db import execute_sql, query_all, utc_now_iso

agent_router = APIRouter(prefix="/api/studio/agent", tags=["agent"])


class AgentAnalyzeRequest(BaseModel):
    query: str
    ml_system: str = "comic_understanding"
    dataset_id: str = ""
    evaluation_id: str = ""


class ApplyDiffRequest(BaseModel):
    target_path: str
    new_content: str
    summary: str
    approved: bool = False


def _detect_data_leakage(dataset_id: str) -> Dict[str, Any]:
    if not dataset_id:
        return {"checked": False, "leakedFiles": []}
    try:
        _, manifest = _load_latest_manifest(dataset_id)
    except Exception:
        return {"checked": False, "leakedFiles": []}

    split_hashes: Dict[str, set[str]] = {"train": set(), "val": set(), "test": set()}
    hash_names: Dict[str, str] = {}
    for it in manifest["items"]:
        sp = it.get("split", "unassigned")
        h = it.get("sha256", "")
        if sp in split_hashes and h:
            split_hashes[sp].add(h)
            hash_names[h] = it.get("filename", h[:8])

    overlap = (split_hashes["train"] & split_hashes["val"]) | (split_hashes["train"] & split_hashes["test"])
    return {"checked": True, "overlapCount": len(overlap), "leakedFiles": [hash_names[h] for h in overlap]}


def _inspect_class_imbalance(dataset_id: str) -> Dict[str, Any]:
    if not dataset_id:
        return {"checked": False}
    try:
        _, manifest = _load_latest_manifest(dataset_id)
    except Exception:
        return {"checked": False}

    counts: Counter[str] = Counter()
    for it in manifest["items"]:
        ann = it.get("annotations", {})
        for b in ann.get("boxes", []):
            counts[b.get("label", "unlabeled")] += 1
        for b in ann.get("bubbles", []):
            counts[b.get("textEmotion", "neutral")] += 1
        if "emotion" in ann:
            counts[ann["emotion"]] += 1

    if not counts:
        return {"checked": True, "counts": {}, "imbalanceRatio": 0.0}
    ratio = round(max(counts.values()) / max(1, min(counts.values())), 2)
    return {"checked": True, "counts": dict(counts), "imbalanceRatio": ratio}


def _build_thought_bubble_diff() -> Optional[Dict[str, Any]]:
    model_path = PROJECT_ROOT / "ml" / "model.py"
    if not model_path.exists():
        return None
    orig = model_path.read_text(encoding="utf-8")
    target_snippet = "        score_threshold: float = 0.45,\n        nms_iou: float = 0.45,"
    new_snippet = "        score_threshold: float = 0.32,\n        nms_iou: float = 0.50,"
    if target_snippet not in orig:
        return None
    proposed = orig.replace(target_snippet, new_snippet, 1)
    diff_lines = list(
        difflib.unified_diff(
            orig.splitlines(keepends=True),
            proposed.splitlines(keepends=True),
            fromfile="a/ml/model.py",
            tofile="b/ml/model.py",
            n=2,
        )
    )
    return {
        "targetPath": "ml/model.py",
        "unifiedDiff": "".join(diff_lines),
        "newContent": proposed,
        "expectedImpact": "Lowers confidence threshold & slightly relaxes NMS IoU to reduce false negatives on small thought_bubble regions.",
        "risks": "May increase false-positive detections if annotation noise exists; verify on held-out split.",
    }


def _query_local_llm_if_configured(prompt: str, context_json: str) -> Optional[str]:
    cfg = load_studio_settings()
    if not cfg.local_llm_endpoint or not cfg.local_llm_model:
        return None
    try:
        resp = httpx.post(
            cfg.local_llm_endpoint,
            json={
                "model": cfg.local_llm_model,
                "messages": [
                    {
                        "role": "system",
                        "content": "You are an ML Engineering Agent inspecting PanelFlow real telemetry and code. Answer concisely with grounded file paths and next steps.",
                    },
                    {"role": "user", "content": f"Context:\n{context_json}\n\nQuestion:\n{prompt}"},
                ],
                "stream": False,
            },
            timeout=12.0,
        )
        if resp.status_code == 200:
            data = resp.json()
            choices = data.get("choices") or []
            if choices:
                return str(choices[0]["message"]["content"])
            if "message" in data:
                return str(data["message"].get("content", ""))
    except Exception:
        return None
    return None


@agent_router.post("/analyze")
def analyze_project(req: AgentAnalyzeRequest) -> Dict[str, Any]:
    cfg = load_studio_settings()
    exps = query_all("SELECT * FROM experiments WHERE ml_system = ? ORDER BY rowid DESC LIMIT 5", (req.ml_system,))
    evals = query_all("SELECT * FROM evaluations WHERE ml_system = ? ORDER BY rowid DESC LIMIT 5", (req.ml_system,))

    target_ds = req.dataset_id or (str(exps[0]["dataset_id"]) if exps and exps[0].get("dataset_id") else "")
    leakage = _detect_data_leakage(target_ds)
    imbalance = _inspect_class_imbalance(target_ds)

    findings: List[str] = []
    recommendations: List[str] = []
    proposed_diffs: List[Dict[str, Any]] = []

    # Inspect training dynamics (failures, overfitting/underfitting)
    for e in exps:
        if e["status"] == "failed":
            findings.append(f"Run `{e['name']}` ({e['id']}) failed: {e.get('notes', 'see log')}.")
        m = json.loads(e.get("metrics_json") or "{}")
        latest = m.get("latest")
        if isinstance(latest, dict):
            tr = latest.get("trainLoss", 0.0)
            vl = latest.get("valLoss", tr)
            if tr > 0 and vl > tr * 1.35:
                findings.append(f"Run `{e['name']}` shows overfitting signal (trainLoss={tr}, valLoss={vl}).")
                recommendations.append("Increase augmentation / weight_decay or collect more validation examples.")
            elif tr > 1.2:
                findings.append(f"Run `{e['name']}` shows underfitting (trainLoss={tr} remains elevated).")
                recommendations.append("Increase epochs, verify annotation coordinates, or raise learning rate.")

    # Inspect evaluations
    if evals:
        top_ev = evals[0]
        m = json.loads(top_ev.get("metrics_json") or "{}")
        per_cls = m.get("perClassRecall")
        if isinstance(per_cls, dict):
            weak = [k for k, v in per_cls.items() if isinstance(v, (int, float)) and v < 0.5]
            if weak:
                findings.append(f"Weak per-class recall detected in evaluation `{top_ev['id']}` for: {', '.join(weak)}.")
                recommendations.append("Inspect false negatives in Evaluation Lab, add samples for weak classes, and tune score_threshold.")

    if leakage.get("overlapCount", 0) > 0:
        findings.append(f"Potential data leakage: {leakage['overlapCount']} identical SHA256 files appear in both train and val/test splits.")
        recommendations.append("Run Deduplicate + Re-Split in Dataset Manager before trusting validation accuracy.")

    if imbalance.get("imbalanceRatio", 0) > 3.0:
        findings.append(f"Class imbalance ratio is {imbalance['imbalanceRatio']}x ({imbalance.get('counts')}).")
        recommendations.append("Annotate minority classes or enable targeted augmentations.")

    q_lower = req.query.lower()
    if "thought" in q_lower or "recall" in q_lower or "threshold" in q_lower or "model 1" in q_lower:
        diff = _build_thought_bubble_diff()
        if diff:
            proposed_diffs.append(diff)

    if not findings:
        findings.append(f"Inspected {len(exps)} experiment(s) and {len(evals)} evaluation(s) for `{req.ml_system}`. No crashes or split leakage detected.")
        recommendations.append("Next step: register annotated samples, train a baseline run, and run held-out Evaluation Lab metrics.")

    context_summary = json.dumps({"findings": findings, "leakage": leakage, "imbalance": imbalance, "recentExperiments": len(exps), "recentEvaluations": len(evals)})
    llm_reply = _query_local_llm_if_configured(req.query, context_summary)

    return {
        "mode": cfg.agent_mode,
        "provider": f"Local LLM ({cfg.local_llm_model})" if llm_reply else "Deterministic Telemetry & Source Analyzer (no external LLM configured)",
        "findings": findings,
        "recommendations": recommendations,
        "leakageCheck": leakage,
        "classImbalance": imbalance,
        "proposedDiffs": proposed_diffs,
        "llmNarrative": llm_reply,
    }


@agent_router.post("/apply-diff")
def apply_proposed_diff(req: ApplyDiffRequest) -> Dict[str, Any]:
    cfg = load_studio_settings()
    if cfg.agent_mode == "approval" and not req.approved:
        raise HTTPException(403, "Approval Mode active: explicit user approval required before modifying files.")

    target = _resolve_safe_path(req.target_path)
    if not target.exists():
        raise HTTPException(404, f"File not found: {req.target_path}")
    prev_content = target.read_text(encoding="utf-8")
    target.write_text(req.new_content, encoding="utf-8")

    audit_id = f"aud-{uuid.uuid4().hex[:8]}"
    execute_sql(
        """
        INSERT INTO agent_audit_logs (id, mode, action_type, summary, diff_preview, approved, rollback_json, created_at)
        VALUES (?, ?, 'file_edit', ?, ?, ?, ?, ?)
        """,
        (
            audit_id,
            cfg.agent_mode,
            req.summary,
            "",
            1 if req.approved or cfg.agent_mode == "autonomous" else 0,
            json.dumps({"path": req.target_path, "previousContent": prev_content}),
            utc_now_iso(),
        ),
    )
    return {"auditId": audit_id, "applied": True, "path": req.target_path}


@agent_router.post("/rollback/{audit_id}")
def rollback_agent_change(audit_id: str) -> Dict[str, Any]:
    rows = query_all("SELECT * FROM agent_audit_logs WHERE id = ?", (audit_id,))
    if not rows:
        raise HTTPException(404, "Audit record not found")
    rb = json.loads(rows[0]["rollback_json"] or "{}")
    if "path" not in rb or "previousContent" not in rb:
        raise HTTPException(400, "No rollback snapshot recorded")
    target = _resolve_safe_path(rb["path"])
    target.write_text(rb["previousContent"], encoding="utf-8")
    return {"auditId": audit_id, "rolledBack": True, "path": rb["path"]}


@agent_router.get("/audit-logs")
def get_agent_audit_logs() -> Dict[str, Any]:
    rows = query_all("SELECT id, mode, action_type, summary, approved, created_at FROM agent_audit_logs ORDER BY rowid DESC")
    return {"logs": rows}
