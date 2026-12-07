"""Phase 4 tests: Background PyTorch training, pause/resume/stop, failure on unannotated data."""

from __future__ import annotations

import io
import time

from fastapi.testclient import TestClient
from PIL import Image

from ml_studio.app import app


def test_training_lifecycle_on_real_annotated_dataset() -> None:
    client = TestClient(app)

    # 1) Create dataset with PNG image
    buf = io.BytesIO()
    Image.new("RGB", (128, 128), (30, 50, 90)).save(buf, format="PNG")
    up = client.post(
        "/api/studio/datasets/upload",
        data={"name": "TrainTest", "ml_system": "comic_understanding"},
        files=[("files", ("page1.png", buf.getvalue(), "image/png"))],
    ).json()
    ds_id = up["datasetId"]

    # Attempting to train without annotations must fail honestly (status == failed)
    bad_run = client.post(
        "/api/studio/training/start",
        json={"ml_system": "comic_understanding", "dataset_id": ds_id, "epochs": 2, "device": "cpu"},
    ).json()
    bad_id = bad_run["runId"]
    for _ in range(25):
        st = client.get(f"/api/studio/training/runs/{bad_id}").json()["run"]["status"]
        if st in ("failed", "completed"):
            break
        time.sleep(0.1)
    assert client.get(f"/api/studio/training/runs/{bad_id}").json()["run"]["status"] == "failed"

    # 2) Annotate item and launch real training run
    det = client.get(f"/api/studio/datasets/{ds_id}").json()
    item_id = det["manifest"]["items"][0]["id"]
    client.put(
        f"/api/studio/datasets/{ds_id}/items/{item_id}/annotate",
        json={
            "annotations": {
                "boxes": [{"label": "panel", "identity": "", "x": 0.05, "y": 0.05, "w": 0.85, "h": 0.85}],
                "polygons": [],
            }
        },
    )

    good_run = client.post(
        "/api/studio/training/start",
        json={"ml_system": "comic_understanding", "dataset_id": ds_id, "epochs": 2, "device": "cpu"},
    ).json()
    run_id = good_run["runId"]
    for _ in range(40):
        detail = client.get(f"/api/studio/training/runs/{run_id}").json()
        if detail["run"]["status"] == "completed":
            break
        time.sleep(0.15)

    final_detail = client.get(f"/api/studio/training/runs/{run_id}").json()
    assert final_detail["run"]["status"] == "completed"
    assert final_detail["run"]["checkpoint_path"].endswith("best_model.pt")
    assert "Epoch 2/2" in final_detail["logs"]
