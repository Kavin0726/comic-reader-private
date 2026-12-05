"""
Transfer-Learning Vision & Process-3 Models for PanelFlow.

Architecture strategy (O(1) bounded memory & fast CPU/GPU execution):
1. Vision Detector (`ComicTransferDetector`):
   - When `torchvision` is installed, wraps pretrained `fasterrcnn_mobilenet_v3_large_fpn`
     with frozen backbone feature extractors and replaces the ROI box predictor head
     for our 7 comic classes.
   - Otherwise, provides `DepthwiseSeparableFPNDetector`, a compact pure-PyTorch FPN grid
     detector with depthwise-separable convolutional blocks (~120K params) predicting
     [objectness, cx, cy, w, h, class_logits...] across a 16x16 spatial grid.
2. Process-3 Classifier (`BubbleEmotionTransferClassifier`):
   - Deterministic char/word TF-IDF / hashing projection (transferable lexicon features)
     feeding a dual-head PyTorch MLP classifier predicting `container_type` and `emotion` + `tone`.
"""

from __future__ import annotations

import hashlib
from typing import Dict, List, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ml import BUBBLE_CONTAINERS, CLASSES, EMOTIONS

try:
    import torchvision
    from torchvision.models.detection import fasterrcnn_mobilenet_v3_large_fpn
    from torchvision.models.detection.faster_rcnn import FastRCNNPredictor

    HAS_TORCHVISION = True
except ImportError:
    HAS_TORCHVISION = False


class DepthwiseSeparableBlock(nn.Module):
    """Low-parameter MobileNet-style depthwise separable conv block."""

    def __init__(self, in_ch: int, out_ch: int, stride: int = 1) -> None:
        super().__init__()
        self.dw = nn.Conv2d(in_ch, in_ch, kernel_size=3, stride=stride, padding=1, groups=in_ch, bias=False)
        self.bn1 = nn.BatchNorm2d(in_ch)
        self.pw = nn.Conv2d(in_ch, out_ch, kernel_size=1, bias=False)
        self.bn2 = nn.BatchNorm2d(out_ch)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = F.relu6(self.bn1(self.dw(x)), inplace=True)
        return F.relu6(self.bn2(self.pw(x)), inplace=True)


class DepthwiseSeparableFPNDetector(nn.Module):
    """
    Lightweight anchor-free grid detector predicting normalized boxes and class probabilities
    on a 16x16 grid over 256x256 input pages (~120K parameters, tiny checkpoint).
    """

    def __init__(self, num_classes: int = len(CLASSES), grid_size: int = 16) -> None:
        super().__init__()
        self.num_classes = num_classes
        self.grid_size = grid_size

        # Stem + 4 downsampling stages (256 -> 128 -> 64 -> 32 -> 16)
        self.backbone = nn.Sequential(
            nn.Conv2d(3, 24, kernel_size=3, stride=2, padding=1, bias=False),
            nn.BatchNorm2d(24),
            nn.ReLU6(inplace=True),
            DepthwiseSeparableBlock(24, 48, stride=2),
            DepthwiseSeparableBlock(48, 96, stride=2),
            DepthwiseSeparableBlock(96, 128, stride=2),
        )
        # Detection head: 1 (objectness) + 4 (cx_offset, cy_offset, w, h) + num_classes
        out_channels = 5 + num_classes
        self.head = nn.Sequential(
            DepthwiseSeparableBlock(128, 128, stride=1),
            nn.Conv2d(128, out_channels, kernel_size=1),
        )

    def freeze_backbone(self) -> None:
        """Freeze early convolutional feature layers for transfer fine-tuning."""
        for idx, layer in enumerate(self.backbone):
            if idx < 4:
                for param in layer.parameters():
                    param.requires_grad = False

    def forward(self, images: torch.Tensor) -> torch.Tensor:
        features = self.backbone(images)
        pooled = F.adaptive_avg_pool2d(features, (self.grid_size, self.grid_size))
        return self.head(pooled)  # (B, 5 + C, G, G)

    @torch.no_grad()
    def predict_boxes(
        self,
        image_tensor: torch.Tensor,
        score_threshold: float = 0.45,
        nms_iou: float = 0.45,
    ) -> Dict[str, List[dict]]:
        """Runs single-image detection and returns panel, character, and bubble lists."""
        self.eval()
        raw = self.forward(image_tensor.unsqueeze(0))[0]  # (5+C, G, G)
        g = self.grid_size
        obj = torch.sigmoid(raw[0])
        cls_probs = torch.softmax(raw[5:], dim=0)

        candidates: List[Tuple[float, int, Tuple[float, float, float, float]]] = []
        for gy in range(g):
            for gx in range(g):
                obj_score = float(obj[gy, gx])
                if obj_score < score_threshold:
                    continue
                probs = cls_probs[:, gy, gx]
                cls_id = int(torch.argmax(probs[1:]).item()) + 1
                conf = float(obj_score * probs[cls_id])
                if conf < score_threshold * 0.7:
                    continue

                cx = (gx + torch.sigmoid(raw[1, gy, gx]).item()) / g
                cy = (gy + torch.sigmoid(raw[2, gy, gx]).item()) / g
                bw = max(0.04, min(0.95, torch.sigmoid(raw[3, gy, gx]).item()))
                bh = max(0.04, min(0.95, torch.sigmoid(raw[4, gy, gx]).item()))
                x0 = max(0.0, cx - bw / 2.0)
                y0 = max(0.0, cy - bh / 2.0)
                w = min(1.0 - x0, bw)
                h = min(1.0 - y0, bh)
                candidates.append((conf, cls_id, (x0, y0, w, h)))

        kept = _simple_nms(candidates, iou_threshold=nms_iou)
        panels: List[dict] = []
        characters: List[dict] = []
        bubbles: List[dict] = []

        for conf, cls_id, (x, y, w, h) in kept:
            cls_name = CLASSES[cls_id]
            rect = {"x": round(x, 4), "y": round(y, 4), "w": round(w, 4), "h": round(h, 4)}
            if cls_name == "panel":
                panels.append(rect)
            elif cls_name == "character":
                characters.append({"rect": rect, "confidence": round(conf, 3), "label": "Character"})
            elif cls_name in ("dialogue_bubble", "thought_bubble", "emotional_bubble", "sfx"):
                kind_map = {
                    "dialogue_bubble": "word",
                    "thought_bubble": "thought",
                    "emotional_bubble": "emotional",
                    "sfx": "sfx",
                }
                bubbles.append({"rect": rect, "kind": kind_map[cls_name], "confidence": round(conf, 3)})

        return {"panels": panels, "characters": characters, "bubbles": bubbles}


def build_transfer_vision_model(prefer_torchvision: bool = True) -> nn.Module:
    """
    Creates the comic vision detector:
    - If `torchvision` is available and `prefer_torchvision=True`, initializes pretrained
      MobileNetV3-FPN FasterRCNN and swaps in a 7-class `FastRCNNPredictor` with frozen backbone.
    - Otherwise returns `DepthwiseSeparableFPNDetector`.
    """
    if prefer_torchvision and HAS_TORCHVISION:
        model = fasterrcnn_mobilenet_v3_large_fpn(weights="DEFAULT")
        for param in model.backbone.parameters():
            param.requires_grad = False
        in_features = model.roi_heads.box_predictor.cls_score.in_features
        model.roi_heads.box_predictor = FastRCNNPredictor(in_features, len(CLASSES))
        return model
    return DepthwiseSeparableFPNDetector(num_classes=len(CLASSES))


def hash_text_features(text: str, dim: int = 256) -> torch.Tensor:
    """
    Deterministic O(L) feature hashing combining word tokens, character 3-grams,
    and punctuation/casing signals for Process-3 bubble classification.
    """
    vec = np.zeros(dim, dtype=np.float32)
    cleaned = text.strip()
    lower = cleaned.lower()

    tokens = [t for t in lower.split() if t]
    for tok in tokens:
        idx = int(hashlib.md5(tok.encode("utf-8")).hexdigest(), 16) % dim
        vec[idx] += 1.0

    for i in range(max(0, len(lower) - 2)):
        tri = lower[i : i + 3]
        idx = int(hashlib.md5(tri.encode("utf-8")).hexdigest(), 16) % dim
        vec[idx] += 0.35

    # Explicit structural stylistic priors in reserved trailing slots
    vec[dim - 4] = 1.0 if "!" in cleaned else 0.0
    vec[dim - 3] = 1.0 if "..." in cleaned else 0.0
    vec[dim - 2] = 1.0 if "?" in cleaned else 0.0
    letters = [c for c in cleaned if c.isalpha()]
    upper_ratio = (sum(1 for c in letters if c.isupper()) / len(letters)) if letters else 0.0
    vec[dim - 1] = float(upper_ratio)

    norm = float(np.linalg.norm(vec))
    if norm > 0:
        vec /= norm
    return torch.from_numpy(vec)


class BubbleEmotionTransferClassifier(nn.Module):
    """
    Process-3 classifier: maps comic bubble text to structured `{kind, emotion, tone}`.
    Uses a frozen random-projection transfer layer + fine-tunable dual classification heads.
    """

    def __init__(self, in_dim: int = 256, hidden_dim: int = 64) -> None:
        super().__init__()
        self.encoder = nn.Linear(in_dim, hidden_dim)
        for p in self.encoder.parameters():
            p.requires_grad = False  # frozen universal projection layer

        self.adapter = nn.Sequential(
            nn.Linear(hidden_dim, hidden_dim),
            nn.ReLU(inplace=True),
        )
        self.container_head = nn.Linear(hidden_dim, len(BUBBLE_CONTAINERS))
        self.emotion_head = nn.Linear(hidden_dim, len(EMOTIONS))

    def forward(self, x: torch.Tensor) -> Tuple[torch.Tensor, torch.Tensor]:
        feat = F.relu(self.encoder(x))
        adapted = self.adapter(feat)
        return self.container_head(adapted), self.emotion_head(adapted)

    @torch.no_grad()
    def classify_text(self, text: str) -> Dict[str, object]:
        self.eval()
        feats = hash_text_features(text).unsqueeze(0)
        c_logits, e_logits = self.forward(feats)
        c_probs = torch.softmax(c_logits[0], dim=0)
        e_probs = torch.softmax(e_logits[0], dim=0)
        c_idx = int(torch.argmax(c_probs).item())
        e_idx = int(torch.argmax(e_probs).item())
        emotion = EMOTIONS[e_idx]
        tone_map = {
            "angry": "sharp / shouting",
            "intense": "urgent / strained",
            "sad": "soft / somber",
            "happy": "bright / warm",
            "whisper": "low / hushed",
            "naughty": "playful / teasing",
            "neutral": "steady conversational",
        }
        return {
            "kind": BUBBLE_CONTAINERS[c_idx],
            "emotion": emotion,
            "tone": tone_map[emotion],
            "confidence": round(float(0.5 * (c_probs[c_idx] + e_probs[e_idx])), 3),
        }


def _box_iou(a: Tuple[float, float, float, float], b: Tuple[float, float, float, float]) -> float:
    ax0, ay0, aw, ah = a
    bx0, by0, bw, bh = b
    ix0 = max(ax0, bx0)
    iy0 = max(ay0, by0)
    ix1 = min(ax0 + aw, bx0 + bw)
    iy1 = min(ay0 + ah, by0 + bh)
    inter = max(0.0, ix1 - ix0) * max(0.0, iy1 - iy0)
    union = aw * ah + bw * bh - inter
    return inter / union if union > 0 else 0.0


def _simple_nms(
    detections: Sequence[Tuple[float, int, Tuple[float, float, float, float]]],
    iou_threshold: float,
) -> List[Tuple[float, int, Tuple[float, float, float, float]]]:
    ordered = sorted(detections, key=lambda d: d[0], reverse=True)
    kept: List[Tuple[float, int, Tuple[float, float, float, float]]] = []
    for cand in ordered:
        c_conf, c_cls, c_box = cand
        if any(k_cls == c_cls and _box_iou(k_box, c_box) > iou_threshold for _, k_cls, k_box in kept):
            continue
        kept.append((c_conf, c_cls, c_box))
    return kept
