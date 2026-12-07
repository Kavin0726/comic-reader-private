"""Phase 2 tests: Dataset upload, validation, dedupe, immutable versioning, split & augmentation."""

from __future__ import annotations

import io
import zipfile
from fastapi.testclient import TestClient
from PIL import Image

from ml_studio.app import app


def _make_png_bytes(color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color).save(buf, format="PNG")
    return buf.getvalue()


def test_dataset_upload_validate_dedupe_split_augment() -> None:
    client = TestClient(app)

    disc = client.get("/api/studio/datasets/discover")
    assert disc.status_code == 200
    assert "candidates" in disc.json()

    img_a = _make_png_bytes((20, 40, 80))
    img_b = _make_png_bytes((120, 40, 80))

    up = client.post(
        "/api/studio/datasets/upload",
        data={"name": "Test Comic Pages", "ml_system": "comic_understanding"},
        files=[
            ("files", ("p1.png", img_a, "image/png")),
            ("files", ("p1_dup.png", img_a, "image/png")),
            ("files", ("p2.png", img_b, "image/png")),
            ("files", ("bad.bin", b"1234", "application/octet-stream")),
        ],
    )
    assert up.status_code == 200
    res = up.json()
    ds_id = res["datasetId"]
    assert res["itemCount"] == 3
    assert len(res["rejected"]) == 1

    # Validate detects duplicate
    val = client.post(f"/api/studio/datasets/{ds_id}/validate").json()
    assert val["duplicateCount"] == 1

    # Deduplicate keeps 2 unique items and increments version to v2
    dedupe = client.post(f"/api/studio/datasets/{ds_id}/deduplicate").json()
    assert dedupe["removedDuplicates"] == 1
    assert dedupe["newVersion"] == "v2"

    # Annotate first item -> creates v3 without modifying v1/v2
    det = client.get(f"/api/studio/datasets/{ds_id}").json()
    first_id = det["manifest"]["items"][0]["id"]
    ann = client.put(
        f"/api/studio/datasets/{ds_id}/items/{first_id}/annotate",
        json={
            "annotations": {
                "boxes": [{"label": "panel", "identity": "", "x": 0.1, "y": 0.1, "w": 0.4, "h": 0.8}],
                "polygons": [],
            }
        },
    ).json()
    assert ann["newVersion"] == "v3"

    # Deterministic split -> v4
    split_res = client.post(
        f"/api/studio/datasets/{ds_id}/split",
        json={"train_ratio": 0.5, "val_ratio": 0.5, "test_ratio": 0.0, "seed": 99},
    ).json()
    assert split_res["newVersion"] == "v4"
    assert sum(split_res["splits"].values()) == 2

    # Horizontal flip augmentation flips box x = 1 - (0.1 + 0.4) = 0.5
    aug = client.post(
        f"/api/studio/datasets/{ds_id}/augment",
        json={"horizontal_flip": True, "brightness_factor": 1.1},
    ).json()
    assert aug["augmentedAdded"] == 2
    assert aug["newVersion"] == "v5"

    det_v5 = client.get(f"/api/studio/datasets/{ds_id}?version=v5").json()
    aug_items = [it for it in det_v5["manifest"]["items"] if it["filename"].startswith("aug_")]
    assert len(aug_items) == 2
    flipped_box = aug_items[0]["annotations"]["boxes"][0]
    assert flipped_box["x"] == 0.5

    # Export zip
    exp = client.get(f"/api/studio/datasets/{ds_id}/export")
    assert exp.status_code == 200
    assert exp.headers["content-type"] == "application/zip"


def test_jp2_inside_cbz_and_zip_upload_and_preview() -> None:
    client = TestClient(app)

    jp2_buf = io.BytesIO()
    Image.new("RGB", (96, 128), (200, 100, 50)).save(jp2_buf, format="JPEG2000")
    jp2_bytes = jp2_buf.getvalue()

    cbz_buf = io.BytesIO()
    with zipfile.ZipFile(cbz_buf, "w") as zf:
        zf.writestr("page_001.jp2", jp2_bytes)
        zf.writestr("page_002.JP2", jp2_bytes)

    up = client.post(
        "/api/studio/datasets/upload",
        data={"name": "Spider-Man JP2 CBZ", "ml_system": "comic_understanding"},
        files=[("files", ("issue001.cbz", cbz_buf.getvalue(), "application/octet-stream"))],
    )
    assert up.status_code == 200
    res = up.json()
    assert res["itemCount"] == 2
    assert res["rejected"] == []

    det = client.get(f"/api/studio/datasets/{res['datasetId']}").json()
    first_item = det["manifest"]["items"][0]
    assert first_item["meta"] == {"mediaType": "image", "width": 96, "height": 128}

    stream_res = client.get(f"/api/studio/datasets/{res['datasetId']}/items/{first_item['id']}/file")
    assert stream_res.status_code == 200
    assert stream_res.headers["content-type"] == "image/png"
    assert stream_res.content[:4] == b"\x89PNG"
