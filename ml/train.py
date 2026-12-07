"""
Training entrypoint for PanelFlow's transfer-learning detector and Process-3 classifier.
Saves lightweight checkpoints under `ml/checkpoints/`.
"""

from __future__ import annotations

import argparse
from pathlib import Path
from typing import Dict

import torch
import torch.nn.functional as F

from ml import BUBBLE_CONTAINERS, EMOTIONS
from ml.dataset import ComicPageDataset, build_process3_corpus
from ml.dialogue_attributor import (
    CharacterDialogueMatcher,
    build_character_dialogue_pairs
)
from ml.model import (
    BubbleEmotionTransferClassifier,
    DepthwiseSeparableFPNDetector,
    hash_text_features,
)
from ml.voice_emotion_model import (
    ParagraphEmotionAdapter,
    build_acoustic_emotion_dataset,
)

CHECKPOINT_DIR = Path(__file__).resolve().parent / "checkpoints"


def _encode_targets_to_grid(
    boxes: torch.Tensor,
    labels: torch.Tensor,
    grid_size: int = 16,
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """Converts normalized xyxy ground truth boxes into dense grid targets."""
    obj_target = torch.zeros((grid_size, grid_size), dtype=torch.float32)
    box_target = torch.zeros((4, grid_size, grid_size), dtype=torch.float32)
    cls_target = torch.zeros((grid_size, grid_size), dtype=torch.long)

    for idx in range(boxes.shape[0]):
        x0, y0, x1, y1 = boxes[idx].tolist()
        cx = 0.5 * (x0 + x1)
        cy = 0.5 * (y0 + y1)
        w = max(0.02, x1 - x0)
        h = max(0.02, y1 - y0)

        gx = min(grid_size - 1, max(0, int(cx * grid_size)))
        gy = min(grid_size - 1, max(0, int(cy * grid_size)))

        obj_target[gy, gx] = 1.0
        box_target[0, gy, gx] = cx * grid_size - gx
        box_target[1, gy, gx] = cy * grid_size - gy
        box_target[2, gy, gx] = w
        box_target[3, gy, gx] = h
        cls_target[gy, gx] = int(labels[idx].item())

    return obj_target, box_target, cls_target


def train_vision_detector(
    epochs: int = 3,
    samples: int = 36,
    coco_json: str | None = None,
) -> Path:
    CHECKPOINT_DIR.mkdir(parents=True, exist_ok=True)
    dataset = ComicPageDataset(num_samples=samples, image_size=256, coco_json_path=coco_json)
    model = DepthwiseSeparableFPNDetector()
    model.freeze_backbone()

    trainable = [p for p in model.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(trainable, lr=3e-3, weight_decay=1e-4)

    model.train()
    for epoch in range(epochs):
        running_loss = 0.0
        for sample in dataset:
            optimizer.zero_grad()
            pred = model(sample.image.unsqueeze(0))[0]  # (5+C, G, G)
            obj_t, box_t, cls_t = _encode_targets_to_grid(sample.boxes, sample.labels, model.grid_size)

            obj_loss = F.binary_cross_entropy_with_logits(pred[0], obj_t)
            pos_mask = obj_t > 0.5
            if pos_mask.any():
                pred_boxes = torch.sigmoid(pred[1:5])[:, pos_mask]
                gt_boxes = box_t[:, pos_mask]
                box_loss = F.smooth_l1_loss(pred_boxes, gt_boxes)

                pred_cls = pred[5:, pos_mask].permute(1, 0)
                gt_cls = cls_t[pos_mask]
                cls_loss = F.cross_entropy(pred_cls, gt_cls)
            else:
                box_loss = pred.sum() * 0.0
                cls_loss = pred.sum() * 0.0

            loss = obj_loss + 2.0 * box_loss + cls_loss
            loss.backward()
            optimizer.step()
            running_loss += float(loss.item())

        avg_loss = running_loss / max(1, len(dataset))
        print(f"[vision] epoch={epoch + 1}/{epochs} loss={avg_loss:.4f}")

    ckpt_path = CHECKPOINT_DIR / "comic_detector.pt"
    torch.save({"state_dict": model.state_dict()}, ckpt_path)
    return ckpt_path


def train_emotion_classifier(epochs: int = 40) -> Path:
    CHECKPOINT_DIR.mkdir(parents=True, exist_ok=True)
    corpus = build_process3_corpus()
    c_to_idx: Dict[str, int] = {k: i for i, k in enumerate(BUBBLE_CONTAINERS)}
    e_to_idx: Dict[str, int] = {k: i for i, k in enumerate(EMOTIONS)}

    x = torch.stack([hash_text_features(txt) for txt, _, _ in corpus])
    y_c = torch.tensor([c_to_idx[c] for _, c, _ in corpus], dtype=torch.long)
    y_e = torch.tensor([e_to_idx[e] for _, _, e in corpus], dtype=torch.long)

    clf = BubbleEmotionTransferClassifier()
    trainable = [p for p in clf.parameters() if p.requires_grad]
    optimizer = torch.optim.AdamW(trainable, lr=8e-3, weight_decay=1e-4)

    clf.train()
    for _ in range(epochs):
        optimizer.zero_grad()
        c_logits, e_logits = clf(x)
        loss = F.cross_entropy(c_logits, y_c) + F.cross_entropy(e_logits, y_e)
        loss.backward()
        optimizer.step()

    print(f"[process-3] trained on {len(corpus)} samples final_loss={float(loss.item()):.4f}")
    ckpt_path = CHECKPOINT_DIR / "emotion_classifier.pt"
    torch.save({"state_dict": clf.state_dict()}, ckpt_path)
    return ckpt_path


def train_dialogue_attributor(epochs: int = 50) -> Path:
    """Trains ML Model 1: `{characters: their dialogues}` attribution matcher."""
    CHECKPOINT_DIR.mkdir(parents=True, exist_ok=True)
    x, y = build_character_dialogue_pairs(num_samples=160)
    model = CharacterDialogueMatcher()
    optimizer = torch.optim.AdamW(model.parameters(), lr=8e-3, weight_decay=1e-4)

    model.train()
    for _ in range(epochs):
        optimizer.zero_grad()
        logits = model(x)
        loss = F.binary_cross_entropy_with_logits(logits, y)
        loss.backward()
        optimizer.step()

    print(f"[dialogue-attributor] trained final_loss={float(loss.item()):.4f}")
    ckpt_path = CHECKPOINT_DIR / "character_dialogue_model.pt"
    torch.save({"state_dict": model.state_dict()}, ckpt_path)
    return ckpt_path


def train_voice_emotion_converter(epochs: int = 100) -> Path:
    """Trains ML Model 2: Single-paragraph emotion segmentation & voice style conversion."""
    CHECKPOINT_DIR.mkdir(parents=True, exist_ok=True)
    feats, labels, target_oh, target_params = build_acoustic_emotion_dataset(samples_per_emotion=36)
    model = ParagraphEmotionAdapter()
    optimizer = torch.optim.AdamW(model.parameters(), lr=1.5e-2, weight_decay=1e-4)

    model.train()
    for _ in range(epochs):
        optimizer.zero_grad()
        cls_logits = model.forward_classify(feats)
        conv_pred = model.forward_convert(feats, target_oh)
        loss = F.cross_entropy(cls_logits, labels) + 3.0 * F.mse_loss(conv_pred, target_params)
        loss.backward()
        optimizer.step()

    print(f"[voice-emotion] trained final_loss={float(loss.item()):.4f}")
    ckpt_path = CHECKPOINT_DIR / "voice_emotion_converter.pt"
    torch.save({"state_dict": model.state_dict()}, ckpt_path)
    return ckpt_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Train all 3 PanelFlow ML models + Process-3")
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--samples", type=int, default=36)
    parser.add_argument("--coco-json", type=str, default=None)
    args = parser.parse_args()

    v_path = train_vision_detector(epochs=args.epochs, samples=args.samples, coco_json=args.coco_json)
    e_path = train_emotion_classifier(epochs=max(30, args.epochs * 10))
    d_path = train_dialogue_attributor(epochs=max(40, args.epochs * 12))
    a_path = train_voice_emotion_converter(epochs=max(50, args.epochs * 16))
    print(
        "Saved checkpoints:\n"
        f"  [Model 1] character-dialogue: {d_path}\n"
        f"  [Model 2] voice-emotion:      {a_path}\n"
        f"  [Model 3] text-panel-vision:  {v_path}\n"
        f"  [Process3] bubble-context:    {e_path}"
    )


if __name__ == "__main__":
    main()
