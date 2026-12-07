"""Local Model Registry with explicit approval/deployment workflow, rollback & artifact export."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from ml_studio import ML_SYSTEMS
from ml_studio.config import ensure_storage_layout, load_studio_settings
from ml_studio.db import execute_sql, query_all, utc_now_iso

registry_router = APIRouter(prefix="/api/studio/registry", tags=["registry"])

VALID_STATUSES = ("Experimental", "Evaluated", "Approved", "Deployed", "Archived")


class RegisterModelRequest(BaseModel):
    ml_system: str
    version: str
    architecture: str
    dataset_version: str = ""
    experiment_id: str = ""
    metrics: Dict[str, Any] = {}
    checkpoint_path: str


class PromoteStatusRequest(BaseModel):
    status: str
    approved: bool = False


def _write_deployment_manifest() -> None:
    cfg = load_studio_settings()
    root = ensure_storage_layout(Path(cfg.storage_root))["root"]
    deployed = query_all("SELECT id, ml_system, version, architecture, checkpoint_path FROM model_registry WHERE status = 'Deployed'")
    mapping = {row["ml_system"]: row for row in deployed}
    (root / "active_deployments.json").write_text(json.dumps(mapping, indent=2), encoding="utf-8")


@registry_router.post("/register")
def register_model_version(req: RegisterModelRequest) -> Dict[str, Any]:
    if req.ml_system not in ML_SYSTEMS:
        raise HTTPException(400, f"Invalid ml_system: {req.ml_system}")
    ckpt = Path(req.checkpoint_path)
    if not ckpt.exists():
        raise HTTPException(404, f"Checkpoint file not found: {req.checkpoint_path}")

    model_id = f"mdl-{uuid.uuid4().hex[:8]}"
    execute_sql(
        """
        INSERT INTO model_registry (
            id, ml_system, version, architecture, dataset_version, experiment_id, metrics_json, checkpoint_path, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Experimental', ?)
        """,
        (
            model_id,
            req.ml_system,
            req.version.strip(),
            req.architecture.strip(),
            req.dataset_version,
            req.experiment_id,
            json.dumps(req.metrics),
            str(ckpt),
            utc_now_iso(),
        ),
    )
    return {"modelId": model_id, "status": "Experimental"}


@registry_router.get("")
def list_registry(ml_system: Optional[str] = None) -> Dict[str, Any]:
    if ml_system:
        rows = query_all("SELECT * FROM model_registry WHERE ml_system = ? ORDER BY rowid DESC", (ml_system,))
    else:
        rows = query_all("SELECT * FROM model_registry ORDER BY rowid DESC")
    return {"models": rows}


@registry_router.post("/{model_id}/status")
def transition_model_status(model_id: str, req: PromoteStatusRequest) -> Dict[str, Any]:
    if req.status not in VALID_STATUSES:
        raise HTTPException(400, f"Invalid status: {req.status}")
    rows = query_all("SELECT * FROM model_registry WHERE id = ?", (model_id,))
    if not rows:
        raise HTTPException(404, "Model version not found")
    row = rows[0]

    if req.status == "Deployed":
        if not req.approved:
            raise HTTPException(403, "Explicit user approval (approved=true) is required before deploying a model.")
        # Demote any previously deployed version for the same ML system cleanly to Approved
        execute_sql(
            "UPDATE model_registry SET status = 'Approved' WHERE ml_system = ? AND status = 'Deployed'",
            (row["ml_system"],),
        )

    execute_sql("UPDATE model_registry SET status = ? WHERE id = ?", (req.status, model_id))
    _write_deployment_manifest()
    return {"modelId": model_id, "status": req.status}


@registry_router.get("/{model_id}/export")
def export_model_artifact(model_id: str):
    rows = query_all("SELECT checkpoint_path, version FROM model_registry WHERE id = ?", (model_id,))
    if not rows:
        raise HTTPException(404, "Model version not found")
    ckpt = Path(rows[0]["checkpoint_path"])
    if not ckpt.exists():
        raise HTTPException(404, "Checkpoint missing on disk")
    return FileResponse(str(ckpt), filename=f"{rows[0]['version']}_{ckpt.name}")
