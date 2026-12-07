"""Storage directory structure and runtime configuration for PanelFlow Studio."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Dict

PROJECT_ROOT = Path(__file__).resolve().parent.parent


@dataclass
class StudioSettings:
    storage_root: str = str(PROJECT_ROOT / "storage")
    max_concurrent_jobs: int = 1
    default_device: str = "auto"
    local_llm_endpoint: str = ""
    local_llm_model: str = ""
    agent_mode: str = "approval"  # "approval" | "autonomous"


SETTINGS_FILE = PROJECT_ROOT / "storage" / "studio_settings.json"


def ensure_storage_layout(root: Path) -> Dict[str, Path]:
    """Creates all isolated storage subdirectories without storing large binaries in SQLite."""
    dirs = {
        "root": root,
        "datasets_uploaded": root / "datasets" / "uploaded",
        "datasets_original": root / "datasets" / "original",
        "datasets_annotated": root / "datasets" / "annotated",
        "datasets_processed": root / "datasets" / "processed",
        "datasets_versions": root / "datasets" / "versions",
        "runs": root / "runs",
        "checkpoints": root / "checkpoints",
        "reports": root / "reports",
        "logs": root / "logs",
        "voice_vaults": root / "voice_vaults",
        "generated_audio": root / "generated_audio",
    }
    for path in dirs.values():
        path.mkdir(parents=True, exist_ok=True)
    return dirs


def load_studio_settings() -> StudioSettings:
    root = PROJECT_ROOT / "storage"
    ensure_storage_layout(root)
    if SETTINGS_FILE.exists():
        try:
            raw = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
            cfg = StudioSettings(
                storage_root=str(raw.get("storage_root", root)),
                max_concurrent_jobs=int(raw.get("max_concurrent_jobs", 1)),
                default_device=str(raw.get("default_device", "auto")),
                local_llm_endpoint=str(raw.get("local_llm_endpoint", "")),
                local_llm_model=str(raw.get("local_llm_model", "")),
                agent_mode=str(raw.get("agent_mode", "approval")),
            )
            ensure_storage_layout(Path(cfg.storage_root))
            return cfg
        except Exception:
            pass
    return StudioSettings()


def save_studio_settings(cfg: StudioSettings) -> StudioSettings:
    target_root = Path(cfg.storage_root)
    ensure_storage_layout(target_root)
    SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
    SETTINGS_FILE.write_text(json.dumps(asdict(cfg), indent=2), encoding="utf-8")
    return cfg
