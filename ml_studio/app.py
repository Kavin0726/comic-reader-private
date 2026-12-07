"""Unified Local FastAPI Backend for PanelFlow ML Studio & Preserved Comic Reader."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any, Dict

from fastapi import APIRouter, FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from ml import server as legacy_infer
from ml_studio import ML_SYSTEMS
from ml_studio.config import (
    StudioSettings,
    ensure_storage_layout,
    load_studio_settings,
    save_studio_settings,
)
from ml_studio.datasets import datasets_router
from ml_studio.agent import agent_router
from ml_studio.code_ops import code_router
from ml_studio.db import init_db, query_all
from ml_studio.evaluator import eval_router, experiments_router
from ml_studio.hardware import get_hardware_snapshot
from ml_studio.models_inspector import models_router
from ml_studio.registry import registry_router
from ml_studio.trainer import training_router
from ml_studio.voice_vault import voice_router

init_db()

app = FastAPI(title="PanelFlow AI/ML Development Studio API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

studio_router = APIRouter(prefix="/api/studio", tags=["studio"])


class SettingsPayload(BaseModel):
    storage_root: str
    max_concurrent_jobs: int = 1
    default_device: str = "auto"
    local_llm_endpoint: str = ""
    local_llm_model: str = ""
    agent_mode: str = "approval"


@studio_router.get("/health")
def studio_health() -> Dict[str, Any]:
    cfg = load_studio_settings()
    ensure_storage_layout(Path(cfg.storage_root))
    return {
        "status": "ok",
        "service": "panelflow-ml-studio",
        "systems": list(ML_SYSTEMS),
        "readerServerHealthy": True,
    }


@studio_router.get("/hardware")
def studio_hardware() -> Dict[str, Any]:
    return get_hardware_snapshot()


@studio_router.get("/settings")
def get_settings() -> Dict[str, Any]:
    cfg = load_studio_settings()
    return {
        "storage_root": cfg.storage_root,
        "max_concurrent_jobs": cfg.max_concurrent_jobs,
        "default_device": cfg.default_device,
        "local_llm_endpoint": cfg.local_llm_endpoint,
        "local_llm_model": cfg.local_llm_model,
        "agent_mode": cfg.agent_mode,
    }


@studio_router.put("/settings")
def update_settings(payload: SettingsPayload) -> Dict[str, Any]:
    saved = save_studio_settings(
        StudioSettings(
            storage_root=payload.storage_root.strip() or load_studio_settings().storage_root,
            max_concurrent_jobs=max(1, min(4, payload.max_concurrent_jobs)),
            default_device=payload.default_device,
            local_llm_endpoint=payload.local_llm_endpoint.strip(),
            local_llm_model=payload.local_llm_model.strip(),
            agent_mode="autonomous" if payload.agent_mode == "autonomous" else "approval",
        )
    )
    return {
        "storage_root": saved.storage_root,
        "max_concurrent_jobs": saved.max_concurrent_jobs,
        "default_device": saved.default_device,
        "local_llm_endpoint": saved.local_llm_endpoint,
        "local_llm_model": saved.local_llm_model,
        "agent_mode": saved.agent_mode,
    }


@studio_router.get("/dashboard")
def studio_dashboard() -> Dict[str, Any]:
    datasets = query_all("SELECT id, ml_system, name, item_count, created_at FROM datasets")
    experiments = query_all(
        "SELECT id, ml_system, name, status, metrics_json, created_at FROM experiments ORDER BY created_at DESC"
    )
    evaluations = query_all(
        "SELECT id, ml_system, metrics_json, created_at FROM evaluations ORDER BY created_at DESC"
    )
    registry = query_all(
        "SELECT id, ml_system, version, status, architecture, created_at FROM model_registry ORDER BY created_at DESC"
    )

    active_runs = [e for e in experiments if e["status"] in ("running", "paused")]
    failed_runs = [e for e in experiments if e["status"] == "failed"]

    per_system: Dict[str, Any] = {}
    for sys_name in ML_SYSTEMS:
        sys_ds = [d for d in datasets if d["ml_system"] == sys_name]
        sys_exps = [e for e in experiments if e["ml_system"] == sys_name]
        sys_evals = [ev for ev in evaluations if ev["ml_system"] == sys_name]
        sys_models = [m for m in registry if m["ml_system"] == sys_name]
        per_system[sys_name] = {
            "datasetCount": len(sys_ds),
            "experimentCount": len(sys_exps),
            "latestVersion": sys_models[0]["version"] if sys_models else None,
            "deployedVersion": next((m["version"] for m in sys_models if m["status"] == "Deployed"), None),
            "lastActivity": sys_exps[0]["created_at"] if sys_exps else None,
            "latestEvaluation": sys_evals[0] if sys_evals else None,
        }

    return {
        "totals": {
            "datasets": len(datasets),
            "experiments": len(experiments),
            "activeRuns": len(active_runs),
            "registeredModels": len(registry),
            "evaluations": len(evaluations),
        },
        "latestVersions": registry[:6],
        "lastTrainingActivity": experiments[0] if experiments else None,
        "recentEvaluations": evaluations[:5],
        "recentErrors": failed_runs[:5],
        "hardware": get_hardware_snapshot(),
        "systems": per_system,
    }


app.include_router(studio_router)
app.include_router(datasets_router)
app.include_router(models_router)
app.include_router(training_router)
app.include_router(eval_router)
app.include_router(experiments_router)
app.include_router(code_router)
app.include_router(agent_router)
app.include_router(registry_router)
app.include_router(voice_router)
# Mount legacy PanelFlow Comic Reader inference routes cleanly without breaking existing contracts
app.include_router(legacy_infer.app.router)


@app.websocket("/ws/monitor")
async def monitor_websocket(websocket: WebSocket) -> None:
    await websocket.accept()
    try:
        while True:
            exps = query_all(
                "SELECT id, ml_system, name, status, metrics_json, device, duration_sec FROM experiments WHERE status IN ('running', 'paused') ORDER BY created_at DESC"
            )
            await websocket.send_json(
                {
                    "type": "telemetry",
                    "hardware": get_hardware_snapshot(),
                    "activeRuns": exps,
                }
            )
            await asyncio.sleep(1.5)
    except WebSocketDisconnect:
        return
