"""Phase 7 tests: AI Engineering Agent diagnostics, approval gating & rollback."""

from __future__ import annotations

from pathlib import Path
from fastapi.testclient import TestClient

from ml_studio.app import app


def test_agent_diagnostics_approval_and_rollback() -> None:
    client = TestClient(app)

    # Ensure approval mode active
    orig_settings = client.get("/api/studio/settings").json()
    client.put("/api/studio/settings", json={**orig_settings, "agent_mode": "approval"})

    resp = client.post(
        "/api/studio/agent/analyze",
        json={"query": "Model 1 has poor recall for thought bubbles.", "ml_system": "comic_understanding"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert len(body["findings"]) >= 1
    assert len(body["proposedDiffs"]) >= 1
    diff = body["proposedDiffs"][0]
    assert diff["targetPath"] == "ml/model.py"

    # Reject applying without approval when in approval mode
    blocked = client.post(
        "/api/studio/agent/apply-diff",
        json={"target_path": diff["targetPath"], "new_content": diff["newContent"], "summary": "test", "approved": False},
    )
    assert blocked.status_code == 403

    # Apply with approval, then rollback immediately so original source stays pristine
    orig_text = Path("ml/model.py").read_text(encoding="utf-8")
    applied = client.post(
        "/api/studio/agent/apply-diff",
        json={"target_path": diff["targetPath"], "new_content": diff["newContent"], "summary": "test apply", "approved": True},
    )
    assert applied.status_code == 200
    audit_id = applied.json()["auditId"]

    rb = client.post(f"/api/studio/agent/rollback/{audit_id}")
    assert rb.status_code == 200
    assert Path("ml/model.py").read_text(encoding="utf-8") == orig_text
