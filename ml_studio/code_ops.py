"""Workspace-scoped file explorer, safe editor persistence, and guarded project terminal."""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ml_studio.config import PROJECT_ROOT

code_router = APIRouter(prefix="/api/studio/code", tags=["code"])

IGNORED_PARTS = {"node_modules", "dist", ".git", "__pycache__", "comics", "storage", ".venv"}
ALLOWED_EXTENSIONS = {
    ".py",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".json",
    ".yaml",
    ".yml",
    ".md",
    ".css",
    ".html",
    ".ini",
    ".ps1",
    ".sql",
    ".txt",
}
HARD_BLOCKED_TOKENS = ("shutdown", "format ", "reg delete", "mkfs", ":(){", "rm -rf /", "del /s /q c:")
APPROVAL_REQUIRED_PREFIXES = ("pip ", "npm install", "npm i ", "rm ", "del ", "remove-item", "git reset", "git checkout --")


def _resolve_safe_path(rel_path: str) -> Path:
    cleaned = rel_path.strip().lstrip("/\\")
    target = (PROJECT_ROOT / cleaned).resolve()
    root = PROJECT_ROOT.resolve()
    if target != root and root not in target.parents:
        raise HTTPException(403, f"Access denied outside workspace root: {rel_path}")
    return target


@code_router.get("/tree")
def list_workspace_tree(q: str = "") -> Dict[str, Any]:
    files: List[Dict[str, Any]] = []
    needle = q.strip().lower()
    for path in sorted(PROJECT_ROOT.rglob("*")):
        if any(part in IGNORED_PARTS for part in path.parts):
            continue
        if not path.is_file():
            continue
        if path.suffix.lower() not in ALLOWED_EXTENSIONS:
            continue
        rel = path.relative_to(PROJECT_ROOT).as_posix()
        if needle and needle not in rel.lower():
            continue
        files.append({
            "path": rel,
            "name": path.name,
            "ext": path.suffix.lower(),
            "sizeBytes": path.stat().st_size,
        })
        if len(files) >= 400:
            break
    return {"root": str(PROJECT_ROOT), "files": files}


@code_router.get("/file")
def read_workspace_file(path: str) -> Dict[str, Any]:
    target = _resolve_safe_path(path)
    if not target.exists() or not target.is_file():
        raise HTTPException(404, f"File not found: {path}")
    if target.stat().st_size > 1_500_000:
        raise HTTPException(413, "File too large to open in editor (>1.5 MB)")
    return {
        "path": target.relative_to(PROJECT_ROOT).as_posix(),
        "content": target.read_text(encoding="utf-8", errors="replace"),
    }


class SaveFileRequest(BaseModel):
    path: str
    content: str


@code_router.put("/file")
def save_workspace_file(req: SaveFileRequest) -> Dict[str, Any]:
    target = _resolve_safe_path(req.path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(req.content, encoding="utf-8")
    return {"path": target.relative_to(PROJECT_ROOT).as_posix(), "savedBytes": len(req.content.encode("utf-8"))}


class CreateFileRequest(BaseModel):
    path: str
    content: str = ""


@code_router.post("/file")
def create_workspace_file(req: CreateFileRequest) -> Dict[str, Any]:
    target = _resolve_safe_path(req.path)
    if target.exists():
        raise HTTPException(409, f"File already exists: {req.path}")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(req.content, encoding="utf-8")
    return {"path": target.relative_to(PROJECT_ROOT).as_posix(), "created": True}


class RenameFileRequest(BaseModel):
    old_path: str
    new_path: str


@code_router.post("/rename")
def rename_workspace_file(req: RenameFileRequest) -> Dict[str, Any]:
    src = _resolve_safe_path(req.old_path)
    dst = _resolve_safe_path(req.new_path)
    if not src.exists():
        raise HTTPException(404, f"Source file not found: {req.old_path}")
    if dst.exists():
        raise HTTPException(409, f"Target already exists: {req.new_path}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    src.rename(dst)
    return {
        "oldPath": src.relative_to(PROJECT_ROOT).as_posix(),
        "newPath": dst.relative_to(PROJECT_ROOT).as_posix(),
    }


class TerminalRequest(BaseModel):
    command: str
    approved: bool = False


@code_router.post("/terminal")
def run_project_terminal(req: TerminalRequest) -> Dict[str, Any]:
    cmd = req.command.strip()
    if not cmd:
        raise HTTPException(400, "Empty command")
    lower = cmd.lower()

    if any(tok in lower for tok in HARD_BLOCKED_TOKENS):
        raise HTTPException(403, "Command blocked by workspace safety policy.")

    needs_approval = any(lower.startswith(pref) or f" {pref}" in lower for pref in APPROVAL_REQUIRED_PREFIXES)
    if needs_approval and not req.approved:
        return {
            "requiresApproval": True,
            "command": cmd,
            "exitCode": -1,
            "stdout": "",
            "stderr": "Approval required for dependency install or destructive/modify operation.",
            "durationSec": 0.0,
        }

    t0 = time.perf_counter()
    env = os.environ.copy()
    fnm_node = r"C:\Users\Kavin\AppData\Roaming\fnm\node-versions\v26.14.0\installation"
    if Path(fnm_node).exists():
        env["PATH"] = f"{fnm_node};{env.get('PATH', '')}"

    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-Command", cmd],
            cwd=str(PROJECT_ROOT),
            env=env,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        return {
            "requiresApproval": False,
            "command": cmd,
            "exitCode": proc.returncode,
            "stdout": proc.stdout[-12000:],
            "stderr": proc.stderr[-8000:],
            "durationSec": round(time.perf_counter() - t0, 3),
        }
    except subprocess.TimeoutExpired:
        return {
            "requiresApproval": False,
            "command": cmd,
            "exitCode": 124,
            "stdout": "",
            "stderr": "Command timed out after 30s.",
            "durationSec": 30.0,
        }
