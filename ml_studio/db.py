"""SQLite metadata store for PanelFlow AI/ML Studio (zero binaries stored in DB)."""

from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional

from ml_studio.config import load_studio_settings


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_db_path() -> Path:
    cfg = load_studio_settings()
    return Path(cfg.storage_root) / "panelflow_studio.db"


@contextmanager
def db_conn() -> Iterator[sqlite3.Connection]:
    path = get_db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with db_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS datasets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                ml_system TEXT NOT NULL,
                source_type TEXT NOT NULL,
                root_path TEXT NOT NULL,
                item_count INTEGER NOT NULL DEFAULT 0,
                manifest_hash TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS dataset_versions (
                id TEXT PRIMARY KEY,
                dataset_id TEXT NOT NULL,
                version TEXT NOT NULL,
                stage TEXT NOT NULL,
                manifest_path TEXT NOT NULL,
                split_seed INTEGER,
                stats_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                FOREIGN KEY(dataset_id) REFERENCES datasets(id)
            );

            CREATE TABLE IF NOT EXISTS experiments (
                id TEXT PRIMARY KEY,
                ml_system TEXT NOT NULL,
                name TEXT NOT NULL,
                architecture TEXT NOT NULL,
                dataset_id TEXT,
                dataset_version TEXT,
                hyperparams_json TEXT NOT NULL DEFAULT '{}',
                metrics_json TEXT NOT NULL DEFAULT '{}',
                checkpoint_path TEXT DEFAULT '',
                log_path TEXT DEFAULT '',
                device TEXT NOT NULL DEFAULT 'cpu',
                duration_sec REAL NOT NULL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'created',
                tags_json TEXT NOT NULL DEFAULT '[]',
                notes TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS evaluations (
                id TEXT PRIMARY KEY,
                ml_system TEXT NOT NULL,
                model_version_id TEXT,
                experiment_id TEXT,
                dataset_id TEXT,
                thresholds_json TEXT NOT NULL DEFAULT '{}',
                metrics_json TEXT NOT NULL DEFAULT '{}',
                failures_json TEXT NOT NULL DEFAULT '[]',
                report_path TEXT DEFAULT '',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS model_registry (
                id TEXT PRIMARY KEY,
                ml_system TEXT NOT NULL,
                version TEXT NOT NULL,
                architecture TEXT NOT NULL,
                dataset_version TEXT DEFAULT '',
                experiment_id TEXT DEFAULT '',
                metrics_json TEXT NOT NULL DEFAULT '{}',
                checkpoint_path TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'Experimental',
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS voice_vaults (
                id TEXT PRIMARY KEY,
                comic_id TEXT NOT NULL,
                comic_title TEXT NOT NULL,
                character_name TEXT NOT NULL,
                source_audio_path TEXT NOT NULL,
                embedding_path TEXT DEFAULT '',
                sample_rate INTEGER NOT NULL DEFAULT 16000,
                snr_db REAL NOT NULL DEFAULT 0.0,
                language TEXT NOT NULL DEFAULT 'en',
                consent_confirmed INTEGER NOT NULL DEFAULT 0,
                model_version TEXT DEFAULT '',
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                UNIQUE(comic_id, character_name)
            );

            CREATE TABLE IF NOT EXISTS agent_audit_logs (
                id TEXT PRIMARY KEY,
                mode TEXT NOT NULL,
                action_type TEXT NOT NULL,
                summary TEXT NOT NULL,
                diff_preview TEXT DEFAULT '',
                approved INTEGER NOT NULL DEFAULT 0,
                rollback_json TEXT DEFAULT '{}',
                created_at TEXT NOT NULL
            );
            """
        )


def query_all(sql: str, params: tuple[Any, ...] = ()) -> List[Dict[str, Any]]:
    with db_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
        return [dict(r) for r in rows]


def execute_sql(sql: str, params: tuple[Any, ...] = ()) -> None:
    with db_conn() as conn:
        conn.execute(sql, params)
