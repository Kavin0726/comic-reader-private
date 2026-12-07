"""Unit and integration verification for all 3 trained PanelFlow ML models + FastAPI."""

from __future__ import annotations

import io
import unittest

from fastapi.testclient import TestClient
from PIL import Image
import torch

from ml.dataset import ComicPageDataset, render_synthetic_comic_page
from ml.dialogue_attributor import CharacterDialogueMatcher
from ml.model import BubbleEmotionTransferClassifier, DepthwiseSeparableFPNDetector
from ml.server import app
from ml.train import (
    train_dialogue_attributor,
    train_emotion_classifier,
    train_vision_detector,
    train_voice_emotion_converter,
)
from ml.voice_emotion_model import EMOTION_PROTOTYPES, ParagraphEmotionAdapter


class PanelFlowMLTests(unittest.TestCase):
    def test_synthetic_dataset_produces_multi_class_boxes(self) -> None:
        img, boxes, labels = render_synthetic_comic_page(size=256)
        self.assertEqual(img.size, (256, 256))
        self.assertGreaterEqual(len(boxes), 6)
        self.assertEqual(len(boxes), len(labels))

        ds = ComicPageDataset(num_samples=4, image_size=256)
        self.assertEqual(len(ds), 4)

    def test_all_three_models_train_save_and_infer(self) -> None:
        d_ckpt = train_dialogue_attributor(epochs=40)
        a_ckpt = train_voice_emotion_converter(epochs=100)
        v_ckpt = train_vision_detector(epochs=1, samples=6)
        e_ckpt = train_emotion_classifier(epochs=20)

        self.assertTrue(d_ckpt.exists())
        self.assertTrue(a_ckpt.exists())
        self.assertTrue(v_ckpt.exists())
        self.assertTrue(e_ckpt.exists())

        # Model 1: {characters: their dialogues}
        matcher = CharacterDialogueMatcher()
        matcher.load_state_dict(torch.load(d_ckpt, map_location="cpu", weights_only=True)["state_dict"])
        mapping = matcher.attribute_dialogues(
            characters=[{"panelId": "p0", "label": "Peter", "rect": {"x": 0.2, "y": 0.35, "w": 0.25, "h": 0.45}}],
            bubbles=[{"panelId": "p0", "kind": "word", "text": "Hey! Watch out!", "rect": {"x": 0.18, "y": 0.08, "w": 0.3, "h": 0.15}}],
        )
        self.assertIn("Peter", mapping)
        self.assertEqual(mapping["Peter"], ["Hey! Watch out!"])

        # Model 2: Paragraph emotion segmentation & style converter
        adapter = ParagraphEmotionAdapter()
        adapter.load_state_dict(torch.load(a_ckpt, map_location="cpu", weights_only=True)["state_dict"])
        seg_pred = adapter.predict_segment_emotion(list(EMOTION_PROTOTYPES["angry"]))
        self.assertEqual(seg_pred["emotion"], "angry")
        conv = adapter.predict_conversion_params(list(EMOTION_PROTOTYPES["neutral"]), "sad")
        self.assertLess(conv["playbackRate"], 1.0)
        self.assertLess(conv["lowpassHz"], 5000.0)

        # Model 3: Vision detector
        detector = DepthwiseSeparableFPNDetector()
        detector.load_state_dict(torch.load(v_ckpt, map_location="cpu", weights_only=True)["state_dict"])
        out = detector.predict_boxes(torch.rand(3, 256, 256), score_threshold=0.1)
        self.assertIn("panels", out)
        self.assertIn("bubbles", out)

        clf = BubbleEmotionTransferClassifier()
        clf.load_state_dict(torch.load(e_ckpt, map_location="cpu", weights_only=True)["state_dict"])
        res = clf.classify_text("KRA-KOOM!")
        self.assertIn("kind", res)

    def test_fastapi_server_endpoints(self) -> None:
        client = TestClient(app)
        health = client.get("/health")
        self.assertEqual(health.status_code, 200)
        self.assertTrue(health.json()["model1DialogueAttributor"])
        self.assertTrue(health.json()["model2VoiceEmotionAdapter"])
        self.assertTrue(health.json()["model3TextPanelDetector"])

        img, _, _ = render_synthetic_comic_page(size=256)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        buf.seek(0)
        detect_resp = client.post("/detect", files={"file": ("page.png", buf, "image/png")})
        self.assertEqual(detect_resp.status_code, 200)
        self.assertGreaterEqual(len(detect_resp.json()["panels"]), 3)

        attr_resp = client.post(
            "/attribute-dialogue",
            json={
                "characters": [{"panelId": "p0", "label": "Jess", "rect": {"x": 0.2, "y": 0.35, "w": 0.25, "h": 0.45}}],
                "bubbles": [{"panelId": "p0", "kind": "word", "text": "Hi! I'm Jess.", "rect": {"x": 0.18, "y": 0.08, "w": 0.3, "h": 0.15}}],
            },
        )
        self.assertEqual(attr_resp.status_code, 200)
        self.assertIn("Jess", attr_resp.json()["characterDialogues"])

        conv_resp = client.post(
            "/convert-voice",
            json={"features6d": list(EMOTION_PROTOTYPES["neutral"]), "targetEmotion": "angry"},
        )
        self.assertEqual(conv_resp.status_code, 200)
        self.assertGreater(conv_resp.json()["gain"], 1.0)


if __name__ == "__main__":
    unittest.main()
