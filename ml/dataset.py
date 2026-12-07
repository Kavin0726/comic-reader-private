"""
Dataset utilities for PanelFlow transfer learning:
1. Procedural asymmetrical comic/manga page generator with exact ground-truth boxes
   for [panel, character, dialogue_bubble, thought_bubble, emotional_bubble, sfx].
2. Optional YOLO / COCO JSON loader for custom user datasets.
3. Process-3 text-container dataset linking text cues to container kind, emotion, and tone.
"""

from __future__ import annotations

import json
import random
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image, ImageDraw
import torch
from torch.utils.data import Dataset

from ml import BUBBLE_CONTAINERS, CLASSES, EMOTIONS

CLASS_TO_ID: Dict[str, int] = {name: idx for idx, name in enumerate(CLASSES)}


@dataclass(frozen=True)
class DetectionSample:
    """Single page sample with tensor image (3, H, W) and normalized xyxy targets."""

    image: torch.Tensor
    boxes: torch.Tensor
    labels: torch.Tensor


def _clamp_box(x0: float, y0: float, x1: float, y1: float) -> Tuple[float, float, float, float]:
    nx0 = max(0.01, min(0.98, x0))
    ny0 = max(0.01, min(0.98, y0))
    nx1 = max(nx0 + 0.02, min(0.99, x1))
    ny1 = max(ny0 + 0.02, min(0.99, y1))
    return (nx0, ny0, nx1, ny1)


def render_synthetic_comic_page(
    size: int = 256,
    rng: Optional[random.Random] = None,
) -> Tuple[Image.Image, List[Tuple[float, float, float, float]], List[int]]:
    """
    Renders a realistic multi-panel asymmetrical comic page with clean gutters,
    dark panel frames, character silhouettes, and speech/thought/emotional/SFX containers.
    Returns (PIL.Image, normalized_boxes_xyxy, class_ids).
    """
    r = rng or random.Random()
    bg_lum = r.choice([245, 250, 238, 18])
    ink_lum = 12 if bg_lum > 128 else 238
    img = Image.new("RGB", (size, size), (bg_lum, bg_lum, bg_lum))
    draw = ImageDraw.Draw(img)

    boxes: List[Tuple[float, float, float, float]] = []
    labels: List[int] = []

    gutter = max(6, int(size * 0.03))
    mid_y = int(size * r.uniform(0.42, 0.56))
    split_top = int(size * r.uniform(0.38, 0.62))
    split_bot = int(size * r.uniform(0.35, 0.66))

    panel_rects = [
        (gutter, gutter, split_top - gutter // 2, mid_y - gutter // 2),
        (split_top + gutter // 2, gutter, size - gutter, mid_y - gutter // 2),
        (gutter, mid_y + gutter // 2, split_bot - gutter // 2, size - gutter),
        (split_bot + gutter // 2, mid_y + gutter // 2, size - gutter, size - gutter),
    ]

    palette = [
        (32, 42, 68),
        (48, 28, 62),
        (24, 58, 56),
        (64, 24, 34),
        (215, 222, 230),
    ]

    for px0, py0, px1, py1 in panel_rects:
        pw = px1 - px0
        ph = py1 - py0
        if pw < 28 or ph < 28:
            continue

        fill_rgb = r.choice(palette)
        draw.rectangle([px0, py0, px1, py1], fill=fill_rgb, outline=(ink_lum, ink_lum, ink_lum), width=2)
        boxes.append(_clamp_box(px0 / size, py0 / size, px1 / size, py1 / size))
        labels.append(CLASS_TO_ID["panel"])

        # Character silhouette (head + torso)
        cx0 = px0 + int(pw * r.uniform(0.18, 0.52))
        cy0 = py0 + int(ph * r.uniform(0.32, 0.50))
        cw = max(14, int(pw * r.uniform(0.28, 0.42)))
        ch = max(18, int(ph * r.uniform(0.38, 0.52)))
        cx1 = min(px1 - 3, cx0 + cw)
        cy1 = min(py1 - 3, cy0 + ch)
        char_rgb = (r.randint(150, 245), r.randint(90, 210), r.randint(60, 220))
        draw.ellipse([cx0 + cw // 4, cy0, cx0 + (3 * cw) // 4, cy0 + cw // 2], fill=char_rgb)
        draw.rectangle([cx0, cy0 + cw // 2, cx1, cy1], fill=char_rgb)
        boxes.append(_clamp_box(cx0 / size, cy0 / size, cx1 / size, cy1 / size))
        labels.append(CLASS_TO_ID["character"])

        # Text container (dialogue / thought / emotional / sfx)
        kind_name = r.choice(["dialogue_bubble", "thought_bubble", "emotional_bubble", "sfx"])
        bx0 = px0 + 4
        by0 = py0 + 4
        bx1 = min(px1 - 4, bx0 + max(18, int(pw * r.uniform(0.45, 0.68))))
        by1 = min(py0 + int(ph * 0.40), by0 + max(14, int(ph * 0.28)))

        if bx1 - bx0 >= 14 and by1 - by0 >= 12:
            if kind_name == "dialogue_bubble":
                draw.rounded_rectangle([bx0, by0, bx1, by1], radius=6, fill=(252, 252, 250), outline=(10, 10, 12), width=2)
                draw.line([bx0 + 4, (by0 + by1) // 2, bx1 - 4, (by0 + by1) // 2], fill=(20, 20, 24), width=2)
            elif kind_name == "thought_bubble":
                draw.ellipse([bx0, by0, bx1, by1], fill=(244, 248, 255), outline=(45, 55, 72), width=1)
                draw.line([bx0 + 4, (by0 + by1) // 2, bx1 - 5, (by0 + by1) // 2], fill=(35, 35, 45), width=1)
            elif kind_name == "emotional_bubble":
                draw.rectangle([bx0, by0, bx1, by1], fill=(255, 242, 180), outline=(220, 38, 38), width=2)
                draw.line([bx0 + 3, (by0 + by1) // 2, bx1 - 3, (by0 + by1) // 2], fill=(20, 10, 10), width=2)
            else:
                draw.polygon([(bx0, by1), (bx0 + 6, by0), (bx1, by0 + 4), (bx1 - 4, by1)], fill=(250, 204, 21), outline=(0, 0, 0))
            boxes.append(_clamp_box(bx0 / size, by0 / size, bx1 / size, by1 / size))
            labels.append(CLASS_TO_ID[kind_name])

    return img, boxes, labels


class ComicPageDataset(Dataset):
    """Dataset supporting either COCO JSON annotations or on-the-fly procedural comic pages."""

    def __init__(
        self,
        num_samples: int = 48,
        image_size: int = 256,
        seed: int = 42,
        coco_json_path: Optional[str] = None,
    ) -> None:
        self.image_size = image_size
        self.samples: List[DetectionSample] = []

        if coco_json_path and Path(coco_json_path).exists():
            self._load_coco(Path(coco_json_path))
        else:
            rng = random.Random(seed)
            for _ in range(num_samples):
                img, boxes, labels = render_synthetic_comic_page(size=image_size, rng=rng)
                arr = np.asarray(img, dtype=np.float32) / 255.0
                tensor = torch.from_numpy(arr).permute(2, 0, 1).contiguous()
                self.samples.append(
                    DetectionSample(
                        image=tensor,
                        boxes=torch.tensor(boxes, dtype=torch.float32),
                        labels=torch.tensor(labels, dtype=torch.long),
                    )
                )

    def _load_coco(self, json_path: Path) -> None:
        payload = json.loads(json_path.read_text(encoding="utf-8"))
        root = json_path.parent
        cat_map = {c["id"]: CLASS_TO_ID.get(c["name"], 1) for c in payload.get("categories", [])}
        ann_by_img: Dict[int, List[dict]] = {}
        for ann in payload.get("annotations", []):
            ann_by_img.setdefault(ann["image_id"], []).append(ann)

        for info in payload.get("images", []):
            img_path = root / info["file_name"]
            if not img_path.exists():
                continue
            with Image.open(img_path).convert("RGB") as im:
                w, h = im.size
                resized = im.resize((self.image_size, self.image_size))
                arr = np.asarray(resized, dtype=np.float32) / 255.0
                tensor = torch.from_numpy(arr).permute(2, 0, 1).contiguous()

            boxes: List[Tuple[float, float, float, float]] = []
            labels: List[int] = []
            for ann in ann_by_img.get(info["id"], []):
                bx, by, bw, bh = ann["bbox"]
                boxes.append(_clamp_box(bx / w, by / h, (bx + bw) / w, (by + bh) / h))
                labels.append(cat_map.get(ann["category_id"], 1))

            if boxes:
                self.samples.append(
                    DetectionSample(
                        image=tensor,
                        boxes=torch.tensor(boxes, dtype=torch.float32),
                        labels=torch.tensor(labels, dtype=torch.long),
                    )
                )

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int) -> DetectionSample:
        return self.samples[idx]


def build_process3_corpus() -> List[Tuple[str, str, str]]:
    """
    Training corpus for Process-3 bubble categorization:
    (text, container_type, emotion).
    """
    seeds: Sequence[Tuple[str, str, str]] = [
        ("Hi! I'm Jess.", "word", "happy"),
        ("Welcome to sector seven.", "word", "neutral"),
        ("Meet me behind the metro at dusk.", "word", "neutral"),
        ("Haha, we actually pulled it off!", "word", "happy"),
        ("Wait... why is nobody answering?", "thought", "sad"),
        ("I shouldn't have trusted them...", "thought", "sad"),
        ("Stay completely silent... footsteps.", "thought", "whisper"),
        ("Shh... don't breathe a word.", "thought", "whisper"),
        ("Hehe... you fell right into it.", "word", "naughty"),
        ("Oh? Trying to outsmart me again?", "emotional", "naughty"),
        ("No! Don't touch that reactor!!", "emotional", "angry"),
        ("GET BACK HERE RIGHT NOW!", "emotional", "angry"),
        ("POWER AT 300%! BRACE!", "emotional", "intense"),
        ("Hold the line! Everything rides on this!", "emotional", "intense"),
        ("I'm sorry... I tried to save them.", "emotional", "sad"),
        ("Thank goodness you made it!", "emotional", "happy"),
        ("KRA-KOOM!", "sfx", "intense"),
        ("VROOOM!", "sfx", "intense"),
        ("SLASH!!", "sfx", "angry"),
        ("TAP... TAP...", "sfx", "whisper"),
        ("BOOM!!", "sfx", "angry"),
    ]
    assert all(c in BUBBLE_CONTAINERS and e in EMOTIONS for _, c, e in seeds)
    return list(seeds)
