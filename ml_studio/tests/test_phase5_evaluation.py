"""Phase 5 tests: Model-specific evaluation metrics & experiment comparison."""

from __future__ import annotations

import io
from fastapi.testclient import TestClient
from PIL import Image

from ml_studio.app import app


def test_evaluation_lab_and_experiments_all_systems() -> None:
    client = TestClient(app)

    # Model 1 evaluation
    buf = io.BytesIO()
    Image.new("RGB", (128, 128), (15, 25, 45)).save(buf, format="PNG")
    up_v = client.post(
        "/api/studio/datasets/upload",
        data={"name": "EvalVision", "ml_system": "comic_understanding"},
        files=[("files", ("p.png", buf.getvalue(), "image/png"))],
    ).json()
    item_id = client.get(f"/api/studio/datasets/{up_v['datasetId']}").json()["manifest"]["items"][0]["id"]
    client.put(
        f"/api/studio/datasets/{up_v['datasetId']}/items/{item_id}/annotate",
        json={"annotations": {"boxes": [{"label": "panel", "identity": "", "x": 0.1, "y": 0.1, "w": 0.8, "h": 0.8}], "polygons": []}},
    )
    ev1 = client.post(
        "/api/studio/evaluations/run",
        json={"ml_system": "comic_understanding", "dataset_id": up_v["datasetId"], "thresholds": {"iou_threshold": 0.5, "min_f1": 0.6}},
    )
    assert ev1.status_code == 200
    assert "mAP_50" in ev1.json()["metrics"]

    # Export CSV report
    csv_resp = client.get(f"/api/studio/evaluations/{ev1.json()['evaluationId']}/export?fmt=csv")
    assert csv_resp.status_code == 200
    assert "text/csv" in csv_resp.headers["content-type"]

    # Model 2 evaluation (CER/WER/speaker)
    up_d = client.post(
        "/api/studio/datasets/upload",
        data={"name": "EvalDialogue", "ml_system": "dialogue_attribution"},
        files=[("files", ("p2.png", buf.getvalue(), "image/png"))],
    ).json()
    item_d = client.get(f"/api/studio/datasets/{up_d['datasetId']}").json()["manifest"]["items"][0]["id"]
    client.put(
        f"/api/studio/datasets/{up_d['datasetId']}/items/{item_d}/annotate",
        json={"annotations": {"bubbles": [{"id": "b1", "ocrText": "Hllo", "correctedText": "Hello", "readingOrder": 1, "speaker": "Peter", "bubbleType": "speech", "textEmotion": "happy"}]}},
    )
    ev2 = client.post(
        "/api/studio/evaluations/run",
        json={"ml_system": "dialogue_attribution", "dataset_id": up_d["datasetId"]},
    )
    assert ev2.status_code == 200
    m2 = ev2.json()["metrics"]
    assert m2["cer"] > 0
    assert m2["wer"] > 0
    assert m2["speakerAttributionAccuracy"] == 1.0
