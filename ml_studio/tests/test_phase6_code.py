"""Phase 6 tests: Workspace file explorer boundaries, file CRUD, and guarded terminal."""

from __future__ import annotations

from fastapi.testclient import TestClient

from ml_studio.app import app


def test_code_studio_safety_and_file_ops() -> None:
    client = TestClient(app)

    tree = client.get("/api/studio/code/tree")
    assert tree.status_code == 200
    paths = [f["path"] for f in tree.json()["files"]]
    assert "ml/model.py" in paths

    # Path traversal blocked strictly
    traversal = client.get("/api/studio/code/file", params={"path": "../../Windows/win.ini"})
    assert traversal.status_code == 403

    # Read workspace file cleanly
    r = client.get("/api/studio/code/file", params={"path": "pytest.ini"})
    assert r.status_code == 200
    assert "pythonpath" in r.json()["content"]

    # Safe command runs cleanly
    term_ok = client.post("/api/studio/code/terminal", json={"command": "python --version", "approved": False})
    assert term_ok.status_code == 200
    assert term_ok.json()["exitCode"] == 0
    assert "Python" in term_ok.json()["stdout"]

    # Install command blocked unless explicitly approved
    term_gate = client.post("/api/studio/code/terminal", json={"command": "pip install something", "approved": False})
    assert term_gate.status_code == 200
    assert term_gate.json()["requiresApproval"] is True
