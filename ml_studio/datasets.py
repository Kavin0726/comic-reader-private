"""Dataset discovery, validation, SHA256 deduplication, annotation versioning, splitting & augmentation."""

from __future__ import annotations

import hashlib
import io
import json
import random
import shutil
import uuid
import zipfile
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from PIL import Image, ImageEnhance
from pydantic import BaseModel
import soundfile as sf

from ml_studio import ML_SYSTEMS
from ml_studio.config import PROJECT_ROOT, ensure_storage_layout, load_studio_settings
from ml_studio.db import execute_sql, query_all, utc_now_iso

ALLOWED_EXTENSIONS = {
    ".jpg",
    ".jpeg",
    ".png",
    ".webp",
    ".jp2",
    ".wav",
    ".flac",
    ".txt",
    ".json",
    ".csv",
    ".zip",
    ".cbz",
}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".jp2"}
AUDIO_EXTS = {".wav", ".flac"}
SKIP_DIRS = {"node_modules", "dist", ".git", "__pycache__", "comics", "storage", ".venv"}

datasets_router = APIRouter(prefix="/api/studio/datasets", tags=["datasets"])


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _inspect_media_metadata(path: Path) -> Dict[str, Any]:
    ext = path.suffix.lower()
    if ext in IMAGE_EXTS:
        try:
            with Image.open(path) as im:
                return {"mediaType": "image", "width": im.width, "height": im.height}
        except Exception:
            return {"mediaType": "image", "corrupt": True}
    if ext in AUDIO_EXTS:
        try:
            info = sf.info(str(path))
            data, sr = sf.read(str(path), always_2d=False)
            mono = data if data.ndim == 1 else np.mean(data, axis=1)
            rms = float(np.sqrt(np.mean(np.square(mono)))) if len(mono) else 0.0
            noise = float(np.percentile(np.abs(mono), 15)) if len(mono) else 1e-4
            snr_db = round(float(20 * np.log10(max(1e-5, rms) / max(1e-5, noise))), 2)
            return {
                "mediaType": "audio",
                "sampleRate": int(sr),
                "durationSec": round(float(info.duration), 2),
                "snrDb": snr_db,
            }
        except Exception:
            return {"mediaType": "audio", "corrupt": True}
    return {"mediaType": "text"}


def _build_manifest_items(root: Path, files: List[Path], ml_system: str) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    for p in sorted(files):
        rel = p.relative_to(root).as_posix()
        meta = _inspect_media_metadata(p)
        items.append(
            {
                "id": uuid.uuid4().hex[:10],
                "filename": p.name,
                "relativePath": rel,
                "absPath": str(p),
                "sha256": _sha256_file(p),
                "sizeBytes": p.stat().st_size,
                "meta": meta,
                "split": "unassigned",
                "annotations": (
                    {"boxes": [], "polygons": []}
                    if ml_system == "comic_understanding"
                    else {"bubbles": [], "readingOrder": []}
                    if ml_system == "dialogue_attribution"
                    else {"speaker": "", "transcript": "", "language": "en", "emotion": "neutral", "consentConfirmed": False}
                ),
            }
        )
    return items


@datasets_router.get("/discover")
def discover_repo_datasets() -> Dict[str, Any]:
    discovered: List[Dict[str, Any]] = []
    scan_roots = [PROJECT_ROOT / "ml", PROJECT_ROOT / "tests", PROJECT_ROOT / "assets", PROJECT_ROOT / "data"]
    for base in scan_roots:
        if not base.exists():
            continue
        files_found: List[Path] = []
        for f in base.rglob("*"):
            if any(part in SKIP_DIRS for part in f.parts):
                continue
            if f.is_file() and f.suffix.lower() in ALLOWED_EXTENSIONS - {".zip"}:
                files_found.append(f)
        if files_found:
            exts = Counter(p.suffix.lower() for p in files_found)
            discovered.append(
                {
                    "path": str(base),
                    "name": base.name,
                    "fileCount": len(files_found),
                    "extensions": dict(exts),
                    "sampleFiles": [p.name for p in files_found[:6]],
                }
            )
    return {"candidates": discovered}


class RegisterRepoDatasetRequest(BaseModel):
    name: str
    ml_system: str
    directory_path: str


@datasets_router.post("/register")
def register_existing_dataset(req: RegisterRepoDatasetRequest) -> Dict[str, Any]:
    if req.ml_system not in ML_SYSTEMS:
        raise HTTPException(400, f"Invalid ml_system: {req.ml_system}")
    target = Path(req.directory_path).resolve()
    if not target.exists() or not target.is_dir():
        raise HTTPException(404, f"Directory not found: {req.directory_path}")

    files = [
        f
        for f in target.rglob("*")
        if f.is_file()
        and not any(part in SKIP_DIRS for part in f.parts)
        and f.suffix.lower() in (ALLOWED_EXTENSIONS - {".zip"})
    ]
    ds_id = f"ds-{uuid.uuid4().hex[:8]}"
    cfg = load_studio_settings()
    dirs = ensure_storage_layout(Path(cfg.storage_root))
    ver_dir = dirs["datasets_versions"] / ds_id / "v1"
    ver_dir.mkdir(parents=True, exist_ok=True)

    # Register references without copying source binaries
    items = _build_manifest_items(target, files, req.ml_system)
    manifest_path = ver_dir / "manifest.json"
    manifest_path.write_text(json.dumps({"items": items}, indent=2), encoding="utf-8")

    execute_sql(
        """
        INSERT INTO datasets (id, name, ml_system, source_type, root_path, item_count, manifest_hash, created_at)
        VALUES (?, ?, ?, 'registered', ?, ?, ?, ?)
        """,
        (ds_id, req.name.strip() or target.name, req.ml_system, str(target), len(items), "", utc_now_iso()),
    )
    execute_sql(
        """
        INSERT INTO dataset_versions (id, dataset_id, version, stage, manifest_path, stats_json, created_at)
        VALUES (?, ?, 'v1', 'original', ?, ?, ?)
        """,
        (uuid.uuid4().hex[:10], ds_id, str(manifest_path), json.dumps({"count": len(items)}), utc_now_iso()),
    )
    return {"datasetId": ds_id, "version": "v1", "itemCount": len(items)}


@datasets_router.post("/upload")
async def upload_dataset(
    name: str = Form(...),
    ml_system: str = Form(...),
    files: List[UploadFile] = File(...),
) -> Dict[str, Any]:
    if ml_system not in ML_SYSTEMS:
        raise HTTPException(400, f"Invalid ml_system: {ml_system}")

    cfg = load_studio_settings()
    dirs = ensure_storage_layout(Path(cfg.storage_root))
    ds_id = f"ds-{uuid.uuid4().hex[:8]}"
    orig_dir = dirs["datasets_original"] / ds_id
    orig_dir.mkdir(parents=True, exist_ok=True)

    saved_files: List[Path] = []
    rejected: List[Dict[str, str]] = []

    for upload in files:
        fname = Path(upload.filename or "file").name
        ext = Path(fname).suffix.lower()
        if ext not in ALLOWED_EXTENSIONS:
            rejected.append({"filename": fname, "reason": f"Unsupported format '{ext}'"})
            continue

        raw = await upload.read()
        if ext in {".zip", ".cbz"}:
            try:
                with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                    for member in zf.infolist():
                        if member.is_dir():
                            continue
                        m_name = Path(member.filename).name
                        m_ext = Path(m_name).suffix.lower()
                        if m_ext not in ALLOWED_EXTENSIONS - {".zip", ".cbz"}:
                            rejected.append({"filename": m_name, "reason": "Unsupported archive entry"})
                            continue
                        dest = orig_dir / m_name
                        if dest.exists():
                            dest = orig_dir / f"{uuid.uuid4().hex[:6]}_{m_name}"
                        dest.write_bytes(zf.read(member.filename))
                        saved_files.append(dest)
            except Exception as exc:
                rejected.append({"filename": fname, "reason": f"Invalid archive: {exc}"})
        else:
            dest = orig_dir / fname
            dest.write_bytes(raw)
            saved_files.append(dest)

    if not saved_files:
        shutil.rmtree(orig_dir, ignore_errors=True)
        raise HTTPException(400, detail={"message": "No valid files uploaded", "rejected": rejected})

    ver_dir = dirs["datasets_versions"] / ds_id / "v1"
    ver_dir.mkdir(parents=True, exist_ok=True)
    items = _build_manifest_items(orig_dir, saved_files, ml_system)
    manifest_path = ver_dir / "manifest.json"
    manifest_path.write_text(json.dumps({"items": items}, indent=2), encoding="utf-8")

    execute_sql(
        """
        INSERT INTO datasets (id, name, ml_system, source_type, root_path, item_count, manifest_hash, created_at)
        VALUES (?, ?, ?, 'uploaded', ?, ?, ?, ?)
        """,
        (ds_id, name.strip() or ds_id, ml_system, str(orig_dir), len(items), "", utc_now_iso()),
    )
    execute_sql(
        """
        INSERT INTO dataset_versions (id, dataset_id, version, stage, manifest_path, stats_json, created_at)
        VALUES (?, ?, 'v1', 'original', ?, ?, ?)
        """,
        (uuid.uuid4().hex[:10], ds_id, str(manifest_path), json.dumps({"count": len(items)}), utc_now_iso()),
    )
    return {"datasetId": ds_id, "version": "v1", "itemCount": len(items), "rejected": rejected}


@datasets_router.get("")
def list_datasets(ml_system: Optional[str] = None) -> Dict[str, Any]:
    if ml_system:
        rows = query_all("SELECT * FROM datasets WHERE ml_system = ? ORDER BY created_at DESC", (ml_system,))
    else:
        rows = query_all("SELECT * FROM datasets ORDER BY created_at DESC")
    versions = query_all("SELECT * FROM dataset_versions ORDER BY created_at DESC")
    by_ds: Dict[str, List[Dict[str, Any]]] = {}
    for v in versions:
        by_ds.setdefault(v["dataset_id"], []).append(v)
    for row in rows:
        row["versions"] = by_ds.get(row["id"], [])
    return {"datasets": rows}


def _load_latest_manifest(dataset_id: str, version: Optional[str] = None) -> tuple[Dict[str, Any], Dict[str, Any]]:
    ds_rows = query_all("SELECT * FROM datasets WHERE id = ?", (dataset_id,))
    if not ds_rows:
        raise HTTPException(404, "Dataset not found")
    if version:
        v_rows = query_all(
            "SELECT * FROM dataset_versions WHERE dataset_id = ? AND version = ? ORDER BY rowid DESC",
            (dataset_id, version),
        )
    else:
        v_rows = query_all(
            "SELECT * FROM dataset_versions WHERE dataset_id = ? ORDER BY rowid DESC",
            (dataset_id,),
        )
    if not v_rows:
        raise HTTPException(404, "Dataset version not found")
    ver = v_rows[0]
    manifest = json.loads(Path(ver["manifest_path"]).read_text(encoding="utf-8"))
    return ver, manifest


def _save_new_version(
    dataset_id: str, stage: str, manifest: Dict[str, Any], split_seed: Optional[int] = None, stats: Optional[Dict[str, Any]] = None
) -> str:
    existing = query_all("SELECT version FROM dataset_versions WHERE dataset_id = ?", (dataset_id,))
    next_ver = f"v{len(existing) + 1}"
    cfg = load_studio_settings()
    dirs = ensure_storage_layout(Path(cfg.storage_root))
    ver_dir = dirs["datasets_versions"] / dataset_id / next_ver
    ver_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = ver_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    execute_sql(
        """
        INSERT INTO dataset_versions (id, dataset_id, version, stage, manifest_path, split_seed, stats_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            uuid.uuid4().hex[:10],
            dataset_id,
            next_ver,
            stage,
            str(manifest_path),
            split_seed,
            json.dumps(stats or {"count": len(manifest.get("items", []))}),
            utc_now_iso(),
        ),
    )
    execute_sql("UPDATE datasets SET item_count = ? WHERE id = ?", (len(manifest.get("items", [])), dataset_id))
    return next_ver


@datasets_router.get("/{dataset_id}")
def get_dataset_detail(dataset_id: str, version: Optional[str] = None) -> Dict[str, Any]:
    ds_rows = query_all("SELECT * FROM datasets WHERE id = ?", (dataset_id,))
    if not ds_rows:
        raise HTTPException(404, "Dataset not found")
    ver, manifest = _load_latest_manifest(dataset_id, version)
    versions = query_all("SELECT * FROM dataset_versions WHERE dataset_id = ? ORDER BY created_at DESC", (dataset_id,))
    return {"dataset": ds_rows[0], "activeVersion": ver, "versions": versions, "manifest": manifest}


class RenameRequest(BaseModel):
    name: str


@datasets_router.patch("/{dataset_id}/rename")
def rename_dataset(dataset_id: str, req: RenameRequest) -> Dict[str, Any]:
    execute_sql("UPDATE datasets SET name = ? WHERE id = ?", (req.name.strip(), dataset_id))
    return {"datasetId": dataset_id, "name": req.name.strip()}


@datasets_router.get("/{dataset_id}/items/{item_id}/file")
def stream_dataset_item(dataset_id: str, item_id: str, version: Optional[str] = None):
    _, manifest = _load_latest_manifest(dataset_id, version)
    item = next((i for i in manifest["items"] if i["id"] == item_id), None)
    if not item:
        raise HTTPException(404, "Item not found")
    fpath = Path(item["absPath"])
    if not fpath.exists():
        raise HTTPException(404, "Source file missing on disk")
    ext = fpath.suffix.lower()
    if ext == ".jp2":
        # Chromium/Edge cannot decode .jp2 natively in <img>, so transcode on the fly for UI preview
        buf = io.BytesIO()
        with Image.open(fpath) as im:
            im.convert("RGB").save(buf, format="PNG")
        buf.seek(0)
        return StreamingResponse(buf, media_type="image/png")
    mime_map = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".wav": "audio/wav",
        ".flac": "audio/flac",
        ".txt": "text/plain; charset=utf-8",
        ".json": "application/json",
        ".csv": "text/csv; charset=utf-8",
    }
    return StreamingResponse(fpath.open("rb"), media_type=mime_map.get(ext, "application/octet-stream"))


class AnnotateItemRequest(BaseModel):
    annotations: Dict[str, Any]


@datasets_router.put("/{dataset_id}/items/{item_id}/annotate")
def save_item_annotation(dataset_id: str, item_id: str, req: AnnotateItemRequest) -> Dict[str, Any]:
    _, manifest = _load_latest_manifest(dataset_id)
    found = False
    for it in manifest["items"]:
        if it["id"] == item_id:
            it["annotations"] = req.annotations
            found = True
            break
    if not found:
        raise HTTPException(404, "Item not found")
    new_ver = _save_new_version(dataset_id, "annotated", manifest)
    return {"datasetId": dataset_id, "newVersion": new_ver}


@datasets_router.post("/{dataset_id}/validate")
def validate_dataset(dataset_id: str, version: Optional[str] = None) -> Dict[str, Any]:
    ds_rows = query_all("SELECT ml_system FROM datasets WHERE id = ?", (dataset_id,))
    if not ds_rows:
        raise HTTPException(404, "Dataset not found")
    ml_system = ds_rows[0]["ml_system"]
    _, manifest = _load_latest_manifest(dataset_id, version)

    issues: List[Dict[str, str]] = []
    class_counts: Counter[str] = Counter()
    seen_hashes: Dict[str, str] = {}
    duplicates: List[str] = []

    for item in manifest["items"]:
        h = item.get("sha256", "")
        if h in seen_hashes:
            duplicates.append(item["filename"])
        else:
            seen_hashes[h] = item["filename"]

        if item.get("meta", {}).get("corrupt"):
            issues.append({"item": item["filename"], "severity": "error", "message": "Unreadable media file"})
        ann = item.get("annotations", {})

        if ml_system == "comic_understanding":
            boxes = ann.get("boxes", [])
            if not boxes:
                issues.append({"item": item["filename"], "severity": "warning", "message": "Unannotated image (0 boxes)"})
            for b in boxes:
                class_counts[b.get("label", "unlabeled")] += 1
                if b.get("w", 0) <= 0.005 or b.get("h", 0) <= 0.005:
                    issues.append({"item": item["filename"], "severity": "error", "message": "Degenerate bbox dimensions"})
        elif ml_system == "dialogue_attribution":
            bubbles = ann.get("bubbles", [])
            if not bubbles:
                issues.append({"item": item["filename"], "severity": "warning", "message": "No dialogue bubbles annotated"})
            for b in bubbles:
                class_counts[b.get("emotion", "neutral")] += 1
                if not b.get("correctedText") and not b.get("ocrText"):
                    issues.append({"item": item["filename"], "severity": "warning", "message": "Bubble missing transcript"})
        elif ml_system == "voice_tts":
            if not ann.get("speaker"):
                issues.append({"item": item["filename"], "severity": "warning", "message": "Missing speaker identity"})
            if not ann.get("transcript"):
                issues.append({"item": item["filename"], "severity": "warning", "message": "Missing audio transcript"})
            if not ann.get("consentConfirmed"):
                issues.append({"item": item["filename"], "severity": "warning", "message": "Permission/consent unconfirmed"})
            class_counts[ann.get("emotion", "neutral")] += 1

    max_c = max(class_counts.values()) if class_counts else 0
    min_c = min(class_counts.values()) if class_counts else 0
    imbalance_ratio = round(max_c / max(1, min_c), 2) if class_counts else 0.0

    return {
        "totalItems": len(manifest["items"]),
        "duplicateCount": len(duplicates),
        "duplicates": duplicates,
        "issueCount": len(issues),
        "issues": issues,
        "classDistribution": dict(class_counts),
        "imbalanceRatio": imbalance_ratio,
    }


@datasets_router.post("/{dataset_id}/deduplicate")
def deduplicate_dataset(dataset_id: str) -> Dict[str, Any]:
    _, manifest = _load_latest_manifest(dataset_id)
    seen = set()
    kept = []
    removed = 0
    for it in manifest["items"]:
        h = it.get("sha256", "")
        if h and h in seen:
            removed += 1
            continue
        seen.add(h)
        kept.append(it)
    manifest["items"] = kept
    new_ver = _save_new_version(dataset_id, "processed", manifest, stats={"removedDuplicates": removed, "count": len(kept)})
    return {"datasetId": dataset_id, "removedDuplicates": removed, "newVersion": new_ver}


class SplitRequest(BaseModel):
    train_ratio: float = 0.7
    val_ratio: float = 0.2
    test_ratio: float = 0.1
    seed: int = 42


@datasets_router.post("/{dataset_id}/split")
def split_dataset(dataset_id: str, req: SplitRequest) -> Dict[str, Any]:
    _, manifest = _load_latest_manifest(dataset_id)
    items = manifest["items"]
    rng = random.Random(req.seed)
    indices = list(range(len(items)))
    rng.shuffle(indices)

    n = len(items)
    n_train = int(round(n * req.train_ratio))
    n_val = int(round(n * req.val_ratio))
    for pos, idx in enumerate(indices):
        if pos < n_train:
            items[idx]["split"] = "train"
        elif pos < n_train + n_val:
            items[idx]["split"] = "val"
        else:
            items[idx]["split"] = "test"

    counts = dict(Counter(it["split"] for it in items))
    new_ver = _save_new_version(dataset_id, "processed", manifest, split_seed=req.seed, stats={"splits": counts, "count": n})
    return {"datasetId": dataset_id, "newVersion": new_ver, "splits": counts}


class AugmentRequest(BaseModel):
    horizontal_flip: bool = True
    brightness_factor: float = 1.12


@datasets_router.post("/{dataset_id}/augment")
def augment_dataset(dataset_id: str, req: AugmentRequest) -> Dict[str, Any]:
    _, manifest = _load_latest_manifest(dataset_id)
    cfg = load_studio_settings()
    dirs = ensure_storage_layout(Path(cfg.storage_root))
    out_dir = dirs["datasets_processed"] / dataset_id / f"aug_{uuid.uuid4().hex[:6]}"
    out_dir.mkdir(parents=True, exist_ok=True)

    new_items: List[Dict[str, Any]] = []
    for it in manifest["items"]:
        src = Path(it["absPath"])
        if it.get("meta", {}).get("mediaType") != "image" or not src.exists():
            continue
        with Image.open(src) as im:
            aug_im = im.convert("RGB")
            if req.horizontal_flip:
                aug_im = aug_im.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            aug_im = ImageEnhance.Brightness(aug_im).enhance(req.brightness_factor)
            out_path = out_dir / f"aug_{src.name}"
            aug_im.save(out_path)

        ann_copy = json.loads(json.dumps(it.get("annotations", {})))
        if req.horizontal_flip and "boxes" in ann_copy:
            for b in ann_copy["boxes"]:
                b["x"] = round(max(0.0, 1.0 - (b["x"] + b["w"])), 4)

        new_items.append(
            {
                **it,
                "id": uuid.uuid4().hex[:10],
                "filename": out_path.name,
                "relativePath": out_path.name,
                "absPath": str(out_path),
                "sha256": _sha256_file(out_path),
                "annotations": ann_copy,
            }
        )

    manifest["items"] = manifest["items"] + new_items
    new_ver = _save_new_version(dataset_id, "processed", manifest, stats={"augmentedAdded": len(new_items), "count": len(manifest["items"])})
    return {"datasetId": dataset_id, "augmentedAdded": len(new_items), "newVersion": new_ver}


@datasets_router.get("/{dataset_id}/export")
def export_dataset(dataset_id: str, version: Optional[str] = None):
    _, manifest = _load_latest_manifest(dataset_id, version)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, indent=2))
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{dataset_id}_export.zip"'},
    )
