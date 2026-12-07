"""Phase 1 tests: Studio FastAPI health, SQLite metadata, hardware telemetry & WebSocket."""

from __future__ import annotations

from fastapi.testclient import TestClient

from ml_studio.app import app


def test_studio_health_and_dashboard() -> None:
    client = TestClient(app)
    health = client.get("/api/studio/health")
    assert health.status_code == 200
    body = health.json()
    assert body["status"] == "ok"
    assert set(body["systems"]) == {"comic_understanding", "dialogue_attribution", "voice_tts"}

    dash = client.get("/api/studio/dashboard")
    assert dash.status_code == 200
    d = dash.json()
    assert "totals" in d
    assert "hardware" in d
    assert d["hardware"]["cpuCount"] >= 1
    assert set(d["systems"].keys()) == {"comic_understanding", "dialogue_attribution", "voice_tts"}


def test_studio_settings_roundtrip() -> None:
    client = TestClient(app)
    orig = client.get("/api/studio/settings").json()
    assert orig["agent_mode"] in ("approval", "autonomous")

    updated = client.put(
        "/api/studio/settings",
        json={
            "storage_root": orig["storage_root"],
            "max_concurrent_jobs": 2,
            "default_device": "cpu",
            "local_llm_endpoint": "",
            "local_llm_model": "",
            "agent_mode": "approval",
        },
    )
    assert updated.status_code == 200
    assert updated.json()["max_concurrent_jobs"] == 2
    assert updated.json()["default_device"] == "cpu"


def test_websocket_monitor_streams_telemetry() -> None:
    client = TestClient(app)
    with client.websocket_connect("/ws/monitor") as ws:
        frame = ws.receive_json()
        assert frame["type"] == "telemetry"
        assert "cpuPercent" in frame["hardware"]
        assert isinstance(frame["activeRuns"], list)


def test_preserved_panelflow_reader_contract() -> None:
    client = TestClient(app)
    legacy_health = client.get("/health")
    assert legacy_health.status_code == 200
    assert legacy_health.json()["status"] == "ok"
