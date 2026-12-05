"""
ML Model 1: Character-to-Dialogue Attribution ({characters: their dialogues}).
Matches detected characters on a comic panel with extracted speech/caption/thought bubbles
using spatial head-proximity priors, container geometry, and text speaker cues.
"""

from __future__ import annotations

import random
from typing import Any, Dict, List, Sequence, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F


def pair_features(
    char_rect: Dict[str, float],
    bubble_rect: Dict[str, float],
    bubble_text: str,
    bubble_kind: str,
    char_rank: int,
) -> torch.Tensor:
    """Builds a 10-dim relational vector between a character region and a bubble region."""
    cx = char_rect["x"] + char_rect["w"] * 0.5
    head_y = char_rect["y"] + char_rect["h"] * 0.2
    bx = bubble_rect["x"] + bubble_rect["w"] * 0.5
    by = bubble_rect["y"] + bubble_rect["h"] * 0.5

    dx = abs(bx - cx)
    dy = head_y - by  # positive when bubble sits above head (standard balloon placement)
    dist = (dx * dx + dy * dy) ** 0.5

    lower = bubble_text.lower()
    has_first_person = 1.0 if any(tok in lower for tok in ("i ", "i'm", "my ", "me")) else 0.0
    is_ellipsis_caption = 1.0 if (bubble_text.startswith("...") or bubble_kind == "thought") else 0.0
    is_sfx = 1.0 if bubble_kind == "sfx" else 0.0
    aspect = min(4.0, bubble_rect["w"] / max(0.02, bubble_rect["h"])) / 4.0
    char_area = min(1.0, char_rect["w"] * char_rect["h"] * 4.0)

    return torch.tensor(
        [
            dx,
            dy,
            dist,
            1.0 / (1.0 + char_rank),
            char_area,
            has_first_person,
            is_ellipsis_caption,
            is_sfx,
            aspect,
            1.0 if bubble_rect["y"] < char_rect["y"] + 0.1 else 0.0,
        ],
        dtype=torch.float32,
    )


class CharacterDialogueMatcher(nn.Module):
    """
    Lightweight MLP scoring affinity (0..1) that a given character speaks a given bubble.
    """

    def __init__(self, in_dim: int = 10, hidden_dim: int = 32) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, hidden_dim),
            nn.ReLU(inplace=True),
            nn.Linear(hidden_dim, hidden_dim // 2),
            nn.ReLU(inplace=True),
            nn.Linear(hidden_dim // 2, 1),
        )

    def forward(self, feats: torch.Tensor) -> torch.Tensor:
        return self.net(feats).squeeze(-1)

    @torch.no_grad()
    def attribute_dialogues(
        self,
        characters: Sequence[Dict[str, Any]],
        bubbles: Sequence[Dict[str, Any]],
    ) -> Dict[str, List[str]]:
        """
        Maps `{character_label: [dialogue_1, dialogue_2, ...]}` cleanly.
        Narrator/ellipsis rectangular captions and SFX route to Narrator/SFX unless
        explicitly anchored to an on-panel speaker.
        """
        self.eval()
        mapping: Dict[str, List[str]] = {}

        for b in bubbles:
            text = str(b.get("text", "")).strip()
            if not text:
                continue
            b_kind = str(b.get("kind", "word"))
            b_rect = b["rect"]
            b_panel = b.get("panelId", "p0")

            if b_kind == "sfx":
                mapping.setdefault("SFX", []).append(text)
                continue

            panel_chars = [
                (idx, c)
                for idx, c in enumerate(characters)
                if c.get("panelId", b_panel) == b_panel
            ]
            if not panel_chars:
                speaker = "Narrator" if b_kind == "thought" else "Speaker"
                mapping.setdefault(speaker, []).append(text)
                continue

            # Captions near top/bottom panel edges with ellipsis default to Narrator unless high score
            feats = torch.stack([
                pair_features(c["rect"], b_rect, text, b_kind, rank)
                for rank, c in panel_chars
            ])
            scores = torch.sigmoid(self.forward(feats))
            best_i = int(torch.argmax(scores).item())
            best_score = float(scores[best_i].item())

            if b_kind == "thought" and text.startswith("...") and best_score < 0.68:
                speaker = "Narrator"
            else:
                char_obj = panel_chars[best_i][1]
                speaker = str(char_obj.get("label") or f"Character #{best_i + 1}")
            mapping.setdefault(speaker, []).append(text)

        return mapping


def build_character_dialogue_pairs(
    num_samples: int = 160, seed: int = 11
) -> Tuple[torch.Tensor, torch.Tensor]:
    """Generates balanced positive & negative (character, bubble) training pairs."""
    rng = random.Random(seed)
    xs: List[torch.Tensor] = []
    ys: List[float] = []

    for _ in range(num_samples):
        cx = rng.uniform(0.15, 0.85)
        cy = rng.uniform(0.35, 0.75)
        char_rect = {"x": cx - 0.1, "y": cy - 0.15, "w": 0.2, "h": 0.35}

        # Positive match: bubble placed just above & slightly offset from character head
        pos_bx = max(0.05, min(0.85, cx + rng.uniform(-0.12, 0.12)))
        pos_by = max(0.04, cy - rng.uniform(0.22, 0.38))
        pos_bubble = {"x": pos_bx - 0.08, "y": pos_by - 0.05, "w": 0.18, "h": 0.11}
        xs.append(pair_features(char_rect, pos_bubble, "Hey! Watch out!", "word", 0))
        ys.append(1.0)

        # Negative match: distant character on opposite side or narrator ellipsis caption
        far_x = 0.12 if cx > 0.5 else 0.88
        neg_bubble = {"x": far_x - 0.08, "y": 0.68, "w": 0.16, "h": 0.1}
        xs.append(pair_features(char_rect, neg_bubble, "...Meanwhile earlier.", "thought", 1))
        ys.append(0.0)

    return torch.stack(xs), torch.tensor(ys, dtype=torch.float32)
