"""
FastAPI Inference Server hosting all 3 trained PanelFlow ML Models:
1. Model 1 (`character_dialogue_model.pt`) -> POST /attribute-dialogue ({characters: their dialogues})
2. Model 2 (`voice_emotion_converter.pt`) -> POST /segment-paragraph & POST /convert-voice
3. Model 3 (`comic_detector.pt` + OpenCV border flood-fill + WinRT OCR) -> POST /detect & POST /ocr-page
"""

from __future__ import annotations

import io
import json
import platform
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Dict, List

import cv2
import numpy as np
from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from PIL import Image
from pydantic import BaseModel
import torch

from ml.dialogue_attributor import CharacterDialogueMatcher
from ml.model import BubbleEmotionTransferClassifier, DepthwiseSeparableFPNDetector
from ml.voice_emotion_model import ParagraphEmotionAdapter

CHECKPOINT_DIR = Path(__file__).resolve().parent / "checkpoints"

app = FastAPI(title="PanelFlow 3-Model ML Inference Service", version="2.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class ClassifyBubbleRequest(BaseModel):
    text: str


class AttributeDialogueRequest(BaseModel):
    characters: List[Dict[str, Any]]
    bubbles: List[Dict[str, Any]]


class SegmentFeaturesItem(BaseModel):
    startSec: float
    durationSec: float
    features6d: List[float]


class SegmentParagraphRequest(BaseModel):
    segments: List[SegmentFeaturesItem]


class ConvertVoiceRequest(BaseModel):
    features6d: List[float]
    targetEmotion: str


class VoiceAnalyzeRequest(BaseModel):
    characterTag: str
    emotion: str = "neutral"
    terminology: Dict[str, Any] = {}


def _load_models() -> tuple[
    DepthwiseSeparableFPNDetector,
    BubbleEmotionTransferClassifier,
    CharacterDialogueMatcher,
    ParagraphEmotionAdapter,
]:
    detector = DepthwiseSeparableFPNDetector()
    v_ckpt = CHECKPOINT_DIR / "comic_detector.pt"
    if v_ckpt.exists():
        detector.load_state_dict(torch.load(v_ckpt, map_location="cpu", weights_only=True)["state_dict"])
    detector.eval()

    classifier = BubbleEmotionTransferClassifier()
    e_ckpt = CHECKPOINT_DIR / "emotion_classifier.pt"
    if e_ckpt.exists():
        classifier.load_state_dict(torch.load(e_ckpt, map_location="cpu", weights_only=True)["state_dict"])
    classifier.eval()

    attributor = CharacterDialogueMatcher()
    d_ckpt = CHECKPOINT_DIR / "character_dialogue_model.pt"
    if d_ckpt.exists():
        attributor.load_state_dict(torch.load(d_ckpt, map_location="cpu", weights_only=True)["state_dict"])
    attributor.eval()

    voice_adapter = ParagraphEmotionAdapter()
    a_ckpt = CHECKPOINT_DIR / "voice_emotion_converter.pt"
    if a_ckpt.exists():
        voice_adapter.load_state_dict(torch.load(a_ckpt, map_location="cpu", weights_only=True)["state_dict"])
    voice_adapter.eval()

    return detector, classifier, attributor, voice_adapter


DETECTOR, EMOTION_CLF, DIALOGUE_MATCHER, VOICE_ADAPTER = _load_models()


def _opencv_panel_fallback(rgb: np.ndarray) -> List[Dict[str, float]]:
    """
    Exterior border flood-fill + morphological closing so interior speech bubbles
    stay sealed inside their parent panel and caption edges are padded cleanly.
    """
    h, w = rgb.shape[:2]
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    border_vals = np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])
    gutter_lum = float(np.median(border_vals))
    bg = (np.abs(gray.astype(np.float32) - gutter_lum) <= 22.0).astype(np.uint8)

    # Flood exterior gutters from border
    flood = np.zeros((h + 2, w + 2), dtype=np.uint8)
    mask_copy = (bg * 255).copy()
    for sx, sy in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)]:
        if mask_copy[sy, sx] == 255:
            cv2.floodFill(mask_copy, flood, (sx, sy), 128)
    fg = np.where(mask_copy == 128, 0, 255).astype(np.uint8)
    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    fg = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, kernel)

    num_labels, _, stats, _ = cv2.connectedComponentsWithStats(fg, connectivity=8)
    min_area = 0.025 * w * h
    rects: List[Dict[str, float]] = []
    for idx in range(1, num_labels):
        x, y, cw, ch, area = stats[idx]
        if area < min_area or cw < w * 0.1 or ch < h * 0.08:
            continue
        pad_x = max(0.0, x / w - 0.004)
        pad_y = max(0.0, y / h - 0.004)
        rects.append({
            "x": round(pad_x, 4),
            "y": round(pad_y, 4),
            "w": round(min(1.0 - pad_x, cw / w + 0.008), 4),
            "h": round(min(1.0 - pad_y, ch / h + 0.008), 4),
        })
    return rects


@app.get("/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "model1DialogueAttributor": (CHECKPOINT_DIR / "character_dialogue_model.pt").exists(),
        "model2VoiceEmotionAdapter": (CHECKPOINT_DIR / "voice_emotion_converter.pt").exists(),
        "model3TextPanelDetector": (CHECKPOINT_DIR / "comic_detector.pt").exists(),
        "process3Classifier": (CHECKPOINT_DIR / "emotion_classifier.pt").exists(),
    }


@app.post("/detect")
async def detect_comic_page(file: UploadFile = File(...)) -> Dict[str, Any]:
    raw = await file.read()
    with Image.open(io.BytesIO(raw)) as pil_img:
        rgb_pil = pil_img.convert("RGB")
        rgb_np = np.asarray(rgb_pil)
        resized = rgb_pil.resize((256, 256))
        tensor = torch.from_numpy(np.asarray(resized, dtype=np.float32) / 255.0).permute(2, 0, 1)

    ml_out = DETECTOR.predict_boxes(tensor, score_threshold=0.45)
    cv_panels = _opencv_panel_fallback(rgb_np)
    panels = cv_panels if cv_panels else ml_out["panels"]

    return {
        "panels": panels,
        "characters": ml_out["characters"],
        "bubbles": ml_out["bubbles"],
    }


@app.post("/attribute-dialogue")
def attribute_dialogue(req: AttributeDialogueRequest) -> Dict[str, Any]:
    mapping = DIALOGUE_MATCHER.attribute_dialogues(req.characters, req.bubbles)
    return {"characterDialogues": mapping}


@app.post("/segment-paragraph")
def segment_paragraph(req: SegmentParagraphRequest) -> Dict[str, Any]:
    labeled = []
    for seg in req.segments:
        pred = VOICE_ADAPTER.predict_segment_emotion(seg.features6d)
        labeled.append({
            "startSec": seg.startSec,
            "durationSec": seg.durationSec,
            "emotion": pred["emotion"],
            "confidence": pred["confidence"],
        })
    return {"slices": labeled}


@app.post("/convert-voice")
def convert_voice(req: ConvertVoiceRequest) -> Dict[str, Any]:
    return VOICE_ADAPTER.predict_conversion_params(req.features6d, req.targetEmotion)


@app.post("/ocr-page")
async def ocr_comic_page(file: UploadFile = File(...)) -> Dict[str, Any]:
    if platform.system() != "Windows":
        return {"width": 0, "height": 0, "lines": []}
    raw = await file.read()
    script_path = Path(__file__).resolve().parent / "win_ocr.ps1"
    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        tmp.write(raw)
        tmp_path = Path(tmp.name)
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script_path), "-ImagePath", str(tmp_path)],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        return json.loads(proc.stdout) if proc.stdout.strip() else {"width": 0, "height": 0, "lines": []}
    finally:
        tmp_path.unlink(missing_ok=True)


@app.post("/classify-bubble")
def classify_bubble(req: ClassifyBubbleRequest) -> Dict[str, Any]:
    return EMOTION_CLF.classify_text(req.text)


@app.post("/voice-analyze")
def voice_analyze(req: VoiceAnalyzeRequest) -> Dict[str, Any]:
    return {
        "accepted": True,
        "characterTag": req.characterTag,
        "emotion": req.emotion,
        "policy": "derived-user-audio-only",
        "reusableAcrossComics": True,
        "terminology": req.terminology,
    }
