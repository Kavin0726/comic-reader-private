"""Programmatic PyTorch nn.Module & Pipeline Introspector for all 3 PanelFlow ML systems."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List

from fastapi import APIRouter, HTTPException
import torch
import torch.nn as nn
import torch.nn.functional as F

from ml.dialogue_attributor import CharacterDialogueMatcher
from ml.model import BubbleEmotionTransferClassifier, DepthwiseSeparableFPNDetector
from ml.voice_emotion_model import ParagraphEmotionAdapter
from ml_studio import ML_SYSTEMS
from ml_studio.config import PROJECT_ROOT, load_studio_settings
from ml_studio.db import query_all

models_router = APIRouter(prefix="/api/studio/models", tags=["models"])


class CharacterReIDEmbedder(nn.Module):
    """Compact CNN producing 128-D L2-normalized visual identity embeddings for recurring characters."""

    def __init__(self, embed_dim: int = 128) -> None:
        super().__init__()
        self.encoder = nn.Sequential(
            nn.Conv2d(3, 32, kernel_size=3, stride=2, padding=1),
            nn.BatchNorm2d(32),
            nn.ReLU(inplace=True),
            nn.Conv2d(32, 64, kernel_size=3, stride=2, padding=1),
            nn.BatchNorm2d(64),
            nn.ReLU(inplace=True),
            nn.Conv2d(64, 128, kernel_size=3, stride=2, padding=1),
            nn.BatchNorm2d(128),
            nn.ReLU(inplace=True),
            nn.AdaptiveAvgPool2d((1, 1)),
        )
        self.proj = nn.Linear(128, embed_dim)

    def forward(self, crops: torch.Tensor) -> torch.Tensor:
        feat = self.encoder(crops).flatten(1)
        return F.normalize(self.proj(feat), dim=-1)


class SpeakerEmbeddingEncoder(nn.Module):
    """Acoustic 64-D speaker embedding encoder over normalized log-mel / MFCC statistics."""

    def __init__(self, in_bins: int = 40, embed_dim: int = 64) -> None:
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv1d(in_bins, 64, kernel_size=3, padding=1),
            nn.ReLU(inplace=True),
            nn.Conv1d(64, 128, kernel_size=3, padding=1),
            nn.ReLU(inplace=True),
        )
        self.head = nn.Linear(128, embed_dim)

    def forward(self, frames: torch.Tensor) -> torch.Tensor:
        pooled = self.conv(frames).mean(dim=-1)
        return F.normalize(self.head(pooled), dim=-1)


def _inspect_module(
    name: str, module: nn.Module, input_shape: List[int], output_shape: List[int], checkpoint_path: Path | None = None
) -> Dict[str, Any]:
    total_params = sum(p.numel() for p in module.parameters())
    trainable_params = sum(p.numel() for p in module.parameters() if p.requires_grad)
    frozen_params = total_params - trainable_params

    layers: List[Dict[str, Any]] = []
    for layer_name, sub in module.named_modules():
        if not layer_name or list(sub.children()):
            continue
        p_tot = sum(p.numel() for p in sub.parameters())
        p_train = sum(p.numel() for p in sub.parameters() if p.requires_grad)
        layers.append(
            {
                "name": layer_name,
                "type": sub.__class__.__name__,
                "params": p_tot,
                "trainable": p_train,
                "frozen": p_tot - p_train,
            }
        )

    ckpt_exists = bool(checkpoint_path and checkpoint_path.exists())
    ckpt_bytes = checkpoint_path.stat().st_size if ckpt_exists and checkpoint_path else 0
    return {
        "componentName": name,
        "className": module.__class__.__name__,
        "inputShape": input_shape,
        "outputShape": output_shape,
        "totalParams": total_params,
        "trainableParams": trainable_params,
        "frozenParams": frozen_params,
        "checkpointPath": str(checkpoint_path) if checkpoint_path else "",
        "checkpointExists": ckpt_exists,
        "fileSizeBytes": ckpt_bytes,
        "deviceCompatibility": ["cpu", "cuda"] if torch.cuda.is_available() else ["cpu"],
        "layers": layers,
    }


def inspect_ml_system(ml_system: str) -> Dict[str, Any]:
    if ml_system not in ML_SYSTEMS:
        raise HTTPException(404, f"Unknown ML system: {ml_system}")

    ckpt_root = PROJECT_ROOT / "ml" / "checkpoints"
    cfg = load_studio_settings()
    studio_ckpts = Path(cfg.storage_root) / "checkpoints"
    registered = query_all(
        "SELECT * FROM model_registry WHERE ml_system = ? ORDER BY rowid DESC", (ml_system,)
    )

    if ml_system == "comic_understanding":
        det = DepthwiseSeparableFPNDetector()
        det.freeze_backbone()
        reid = CharacterReIDEmbedder()
        components = [
            _inspect_module("Panel & Bubble FPN Detector", det, [1, 3, 256, 256], [1, 12, 16, 16], ckpt_root / "comic_detector.pt"),
            _inspect_module("Character Re-ID Embedder", reid, [1, 3, 128, 128], [1, 128], studio_ckpts / "character_reid.pt"),
        ]
        pipeline = [
            {"stage": 1, "name": "Comic Page Preprocessing", "kind": "resize + normalize", "outputs": "Tensor (3, 256, 256)"},
            {"stage": 2, "name": "DepthwiseSeparableFPNDetector", "kind": "pytorch_cnn", "outputs": "Panels, Characters, Bubbles, SFX"},
            {"stage": 3, "name": "CharacterReIDEmbedder", "kind": "pytorch_cnn", "outputs": "128-D Character Identity Embeddings"},
        ]
    elif ml_system == "dialogue_attribution":
        matcher = CharacterDialogueMatcher()
        clf = BubbleEmotionTransferClassifier()
        components = [
            _inspect_module("Character-Dialogue Matcher", matcher, [1, 10], [1], ckpt_root / "character_dialogue_model.pt"),
            _inspect_module("Bubble & Text Emotion Classifier", clf, [1, 256], [1, 4], ckpt_root / "emotion_classifier.pt"),
        ]
        pipeline = [
            {"stage": 1, "name": "Bubble Text Extraction (OCR + Corrections)", "kind": "ocr_engine", "outputs": "Normalized text lines & bounding boxes"},
            {"stage": 2, "name": "Topological Flow Ordering", "kind": "graph_sort", "outputs": "Ordered sequence (LTR/RTL/Vertical)"},
            {"stage": 3, "name": "CharacterDialogueMatcher", "kind": "pytorch_mlp", "outputs": "Character -> Dialogue attribution scores"},
            {"stage": 4, "name": "BubbleEmotionTransferClassifier", "kind": "pytorch_mlp", "outputs": "Bubble type + Text/Visual Emotion"},
        ]
    else:
        spk = SpeakerEmbeddingEncoder()
        adapter = ParagraphEmotionAdapter()
        components = [
            _inspect_module("Acoustic Speaker Encoder", spk, [1, 40, 128], [1, 64], studio_ckpts / "speaker_encoder.pt"),
            _inspect_module("Expressive Emotion Adapter", adapter, [1, 6], [1, 7], ckpt_root / "voice_emotion_converter.pt"),
        ]
        pipeline = [
            {"stage": 1, "name": "Audio Quality & Consent Gate", "kind": "dsp_validator", "outputs": "Denoised mono waveform + SNR metadata"},
            {"stage": 2, "name": "SpeakerEmbeddingEncoder", "kind": "pytorch_1dcnn", "outputs": "Per-comic isolated 64-D Speaker Vector"},
            {"stage": 3, "name": "Expressive Emotion Conditioning", "kind": "pytorch_mlp", "outputs": "Emotion embedding + prosody conditioning"},
            {"stage": 4, "name": "Speaker-Conditioned TTS Synthesizer", "kind": "tts_interface", "outputs": "Synthesized speech WAV (requires cached TTS weights or Windows SpeechSynthesizer fallback clearly labeled)"},
        ]

    return {
        "mlSystem": ml_system,
        "totalParams": sum(c["totalParams"] for c in components),
        "trainableParams": sum(c["trainableParams"] for c in components),
        "frozenParams": sum(c["frozenParams"] for c in components),
        "pipeline": pipeline,
        "components": components,
        "registeredVersions": registered,
    }


@models_router.get("/{ml_system}")
def get_model_architecture(ml_system: str) -> Dict[str, Any]:
    return inspect_ml_system(ml_system)


@models_router.get("/{ml_system}/compare")
def compare_checkpoints(ml_system: str, path_a: str = "", path_b: str = "") -> Dict[str, Any]:
    if ml_system not in ML_SYSTEMS:
        raise HTTPException(404, "Unknown ML system")

    def summarize(p_str: str) -> Dict[str, Any]:
        if not p_str:
            return {"exists": False}
        p = Path(p_str)
        if not p.exists():
            return {"exists": False, "path": str(p)}
        loaded = torch.load(p, map_location="cpu", weights_only=True)
        sd = loaded.get("state_dict", loaded) if isinstance(loaded, dict) else {}
        param_count = int(sum(v.numel() for v in sd.values() if isinstance(v, torch.Tensor)))
        return {
            "exists": True,
            "path": str(p),
            "sizeBytes": p.stat().st_size,
            "tensorCount": len(sd),
            "totalTensorParams": param_count,
            "keysSample": list(sd.keys())[:12],
        }

    return {"mlSystem": ml_system, "left": summarize(path_a), "right": summarize(path_b)}
