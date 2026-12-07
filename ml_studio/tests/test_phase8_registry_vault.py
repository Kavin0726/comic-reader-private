"""Phase 8 tests: Model Registry workflow, approval gates, and per-comic isolated Voice Vaults."""

from __future__ import annotations

import io
import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

from ml_studio.app import app


def _make_wav_bytes(freq: float = 220.0) -> bytes:
    sr = 16000
    t = np.linspace(0, 0.5, int(sr * 0.5), endpoint=False)
    samples = (0.3 * np.sin(2 * np.pi * freq * t)).astype(np.float32)
    buf = io.BytesIO()
    sf.write(buf, samples, sr, format="WAV")
    return buf.getvalue()


def test_registry_approval_deploy_and_export() -> None:
    client = TestClient(app)

    reg = client.post(
        "/api/studio/registry/register",
        json={
            "ml_system": "comic_understanding",
            "version": "v8.0.0",
            "architecture": "DepthwiseSeparableFPNDetector",
            "checkpoint_path": "ml/checkpoints/comic_detector.pt",
        },
    )
    assert reg.status_code == 200
    model_id = reg.json()["modelId"]
    assert reg.json()["status"] == "Experimental"

    # Deploying without explicit approval must return 403
    denied = client.post(f"/api/studio/registry/{model_id}/status", json={"status": "Deployed", "approved": False})
    assert denied.status_code == 403

    # Deploying with explicit approval succeeds
    ok = client.post(f"/api/studio/registry/{model_id}/status", json={"status": "Deployed", "approved": True})
    assert ok.status_code == 200
    assert ok.json()["status"] == "Deployed"

    exp = client.get(f"/api/studio/registry/{model_id}/export")
    assert exp.status_code == 200


def test_voice_vault_per_comic_isolation_and_tts_synthesis() -> None:
    client = TestClient(app)
    wav_bytes = _make_wav_bytes(220.0)

    # Consent required
    no_consent = client.post(
        "/api/studio/voice-vaults/profiles",
        data={
            "comic_id": "comic-alpha",
            "comic_title": "Alpha",
            "character_name": "Character 1",
            "language": "en",
            "consent_confirmed": "false",
        },
        files={"audio": ("voice.wav", wav_bytes, "audio/wav")},
    )
    assert no_consent.status_code == 400

    # Create Character 1 ONLY inside comic-alpha
    created = client.post(
        "/api/studio/voice-vaults/profiles",
        data={
            "comic_id": "comic-alpha",
            "comic_title": "Alpha",
            "character_name": "Character 1",
            "language": "en",
            "consent_confirmed": "true",
        },
        files={"audio": ("voice.wav", wav_bytes, "audio/wav")},
    )
    assert created.status_code == 200

    # Attempting to synthesize Character 1 for comic-beta must NOT leak comic-alpha's voice
    isolated = client.post(
        "/api/studio/voice-vaults/synthesize",
        json={"comic_id": "comic-beta", "character_name": "Character 1", "text": "Testing isolation.", "emotion": "neutral"},
    )
    assert isolated.status_code == 404

    # Synthesizing novel dialogue text inside comic-alpha succeeds cleanly
    synth = client.post(
        "/api/studio/voice-vaults/synthesize",
        json={"comic_id": "comic-alpha", "character_name": "Character 1", "text": "Panel flow test complete.", "emotion": "happy"},
    )
    assert synth.status_code == 200
    audio_url = synth.json()["audioUrl"]
    audio_resp = client.get(audio_url)
    assert audio_resp.status_code == 200
    assert len(audio_resp.content) > 1000
