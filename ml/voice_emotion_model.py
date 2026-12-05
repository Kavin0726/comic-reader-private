"""
ML Model 2: Paragraph-Embedded Multi-Emotion Voice Conditioning & Style Converter.

Handles the user's Sketch 1 & Sketch 2 audio workflow:
1. Takes ONE user audio sample (a single paragraph with multiple emotions embedded along
   it, or any word/sentence) and classifies voiced slices into emotions
   `[neutral, happy, sad, angry, intense, naughty, whisper]`.
2. Predicts continuous acoustic transformation parameters `(pitch_ratio, tempo_rate,
   energy_gain, lowpass_norm, grit_drive)` to convert an existing user voice slice into any
   target comic emotion (e.g. turning neutral/happy -> angry for `"Hi ...!"` without AI TTS).
"""

from __future__ import annotations

import random
from typing import Dict, List, Tuple

import torch
import torch.nn as nn

from ml import EMOTIONS

EMOTION_TO_IDX: Dict[str, int] = {e: i for i, e in enumerate(EMOTIONS)}

# Canonical acoustic prototypes (rms, zcr_norm, f0_norm, tilt, dur_norm, crest)
EMOTION_PROTOTYPES: Dict[str, Tuple[float, float, float, float, float, float]] = {
    "neutral": (0.42, 0.35, 0.45, 0.50, 0.45, 0.40),
    "happy":   (0.62, 0.55, 0.68, 0.72, 0.40, 0.55),
    "sad":     (0.24, 0.22, 0.30, 0.28, 0.72, 0.25),
    "angry":   (0.88, 0.78, 0.76, 0.85, 0.32, 0.85),
    "intense": (0.82, 0.68, 0.70, 0.78, 0.35, 0.78),
    "naughty": (0.52, 0.50, 0.60, 0.64, 0.50, 0.52),
    "whisper": (0.14, 0.82, 0.25, 0.20, 0.60, 0.18),
}

# Target DSP style transforms [pitch_ratio, tempo_rate, energy_gain, cutoff_norm, grit_drive]
TARGET_STYLE_TRANSFORMS: Dict[str, Tuple[float, float, float, float, float]] = {
    "neutral": (1.00, 1.00, 1.00, 0.75, 0.00),
    "happy":   (1.07, 1.06, 1.08, 0.85, 0.05),
    "sad":     (0.92, 0.90, 0.78, 0.38, 0.00),
    "angry":   (1.09, 1.12, 1.32, 0.95, 0.35),
    "intense": (1.06, 1.08, 1.24, 0.90, 0.22),
    "naughty": (1.04, 1.02, 1.00, 0.70, 0.10),
    "whisper": (0.96, 0.94, 0.52, 0.22, 0.00),
}


class ParagraphEmotionAdapter(nn.Module):
    """
    Dual-head ML model:
    - `classify_head`: identifies which emotion each window of a single recorded paragraph expresses.
    - `convert_head`: computes acoustic conversion parameters (`convert_sample`) from
      [source_acoustic_6d, target_emotion_onehot_7d] -> 5D DSP transform preserving user vocal identity.
    """

    def __init__(self, acoustic_dim: int = 6, num_emotions: int = len(EMOTIONS)) -> None:
        super().__init__()
        self.num_emotions = num_emotions
        self.classify_head = nn.Sequential(
            nn.Linear(acoustic_dim, 32),
            nn.ReLU(inplace=True),
            nn.Linear(32, num_emotions),
        )
        self.convert_head = nn.Sequential(
            nn.Linear(acoustic_dim + num_emotions, 32),
            nn.ReLU(inplace=True),
            nn.Linear(32, 5),
        )

    def forward_classify(self, feats: torch.Tensor) -> torch.Tensor:
        return self.classify_head(feats)

    def forward_convert(self, feats: torch.Tensor, target_onehot: torch.Tensor) -> torch.Tensor:
        x = torch.cat([feats, target_onehot], dim=-1)
        return self.convert_head(x)

    @torch.no_grad()
    def predict_segment_emotion(self, features_6d: List[float]) -> Dict[str, object]:
        self.eval()
        x = torch.tensor(features_6d, dtype=torch.float32).unsqueeze(0)
        probs = torch.softmax(self.forward_classify(x)[0], dim=0)
        idx = int(torch.argmax(probs).item())
        return {
            "emotion": EMOTIONS[idx],
            "confidence": round(float(probs[idx].item()), 3),
        }

    @torch.no_grad()
    def predict_conversion_params(
        self, features_6d: List[float], target_emotion: str
    ) -> Dict[str, float]:
        self.eval()
        x = torch.tensor(features_6d, dtype=torch.float32).unsqueeze(0)
        onehot = torch.zeros((1, self.num_emotions), dtype=torch.float32)
        onehot[0, EMOTION_TO_IDX.get(target_emotion, 0)] = 1.0
        out = self.forward_convert(x, onehot)[0].tolist()
        return {
            "playbackRate": round(max(0.82, min(1.22, float(out[0]))), 3),
            "tempoRate": round(max(0.82, min(1.22, float(out[1]))), 3),
            "gain": round(max(0.45, min(1.45, float(out[2]))), 3),
            "lowpassHz": round(max(900.0, min(8000.0, 900.0 + float(out[3]) * 7100.0)), 1),
            "gritDrive": round(max(0.0, min(0.6, float(out[4]))), 3),
        }


def build_acoustic_emotion_dataset(
    samples_per_emotion: int = 32, seed: int = 7
) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
    rng = random.Random(seed)
    feats: List[List[float]] = []
    labels: List[int] = []
    targets_onehot: List[List[float]] = []
    transforms: List[List[float]] = []

    for emo in EMOTIONS:
        proto = EMOTION_PROTOTYPES[emo]
        for _ in range(samples_per_emotion):
            noisy = [max(0.0, min(1.0, v + rng.gauss(0.0, 0.06))) for v in proto]
            feats.append(noisy)
            labels.append(EMOTION_TO_IDX[emo])

            tgt = rng.choice(EMOTIONS)
            oh = [1.0 if e == tgt else 0.0 for e in EMOTIONS]
            targets_onehot.append(oh)
            transforms.append(list(TARGET_STYLE_TRANSFORMS[tgt]))

    return (
        torch.tensor(feats, dtype=torch.float32),
        torch.tensor(labels, dtype=torch.long),
        torch.tensor(targets_onehot, dtype=torch.float32),
        torch.tensor(transforms, dtype=torch.float32),
    )
