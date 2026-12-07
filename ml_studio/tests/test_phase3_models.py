"""Phase 3 tests: Programmatic PyTorch nn.Module inspection & checkpoint comparator."""

from __future__ import annotations

from fastapi.testclient import TestClient

from ml_studio.app import app


def test_model_explorer_all_three_systems() -> None:
    client = TestClient(app)

    for sys_id in ("comic_understanding", "dialogue_attribution", "voice_tts"):
        resp = client.get(f"/api/studio/models/{sys_id}")
        assert resp.status_code == 200
        body = resp.json()
        assert body["totalParams"] > 0
        assert len(body["components"]) == 2
        assert len(body["pipeline"]) >= 3
        for comp in body["components"]:
            assert len(comp["layers"]) > 0
            assert comp["trainableParams"] + comp["frozenParams"] == comp["totalParams"]

    cmp = client.get(
        "/api/studio/models/comic_understanding/compare",
        params={"path_a": "ml/checkpoints/comic_detector.pt", "path_b": "ml/checkpoints/emotion_classifier.pt"},
    )
    assert cmp.status_code == 200
    c_body = cmp.json()
    assert c_body["left"]["exists"] is True
    assert c_body["left"]["totalTensorParams"] > 0
