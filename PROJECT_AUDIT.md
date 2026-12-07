# PanelFlow Repository Audit (`PROJECT_AUDIT.md`)

**Audit Date:** 2026-12-07  
**Auditor Role:** Senior ML Engineer / ML Infrastructure Architect  
**Scope:** Full technical inspection of the PanelFlow workspace (`c:\Users\Kavin\Downloads\Comic Reader`). No source code was modified during this audit.

---

## 1. Environment, Hardware & Dependency Inventory

### Hardware Profile (Observed Directly)
- **OS:** Windows 11 (`10.0.26300-SP0`, 64-bit)
- **CPU:** 10 cores/threads (`torch.get_num_threads() == 10`)
- **System RAM:** ~15.6 GiB (`16,802,746,368` bytes)
- **GPUs Detected:** `NVIDIA GeForce RTX 4060 Laptop GPU` + `Intel(R) UHD Graphics`
- **CUDA Runtime in PyTorch:** `torch 2.11.0+cpu` (`torch.cuda.is_available() == False` — CPU wheel is currently installed; CUDA acceleration is available on this machine only if a CUDA-enabled PyTorch wheel is explicitly installed with user permission)

### Existing Frontend & Node Tooling (`package.json`)
- **Build / Test:** `vite ^6.2.2`, `typescript ^5.8.2`, `vitest ^3.0.9`, `jsdom ^26.1.0`
- **Runtime Dependencies:** `fflate ^0.8.2`, `dompurify ^3.2.4`, `@supabase/supabase-js ^2.120.0`, `invokers-polyfill ^0.5.4`, `@oddbird/popover-polyfill ^0.5.0`
- **Missing for ML Studio UI:** `react`, `react-dom`, `tailwindcss`, `@monaco-editor/react` (or `monaco-editor`), `plotly.js-dist-min` (or charting library) are not yet installed.

### Existing Python Environment
- **Installed:** `Python 3.13.7`, `torch 2.11.0+cpu`, `fastapi 0.125.0`, `uvicorn 0.38.0`, `pydantic 2.12.5`, `cv2 4.13.0`, `PIL 12.0.0`, `numpy 2.3.4`, `scipy 1.16.3`, `scikit-learn 1.7.2`, `transformers 4.57.3`, `soundfile 0.13.1`, `librosa 0.11.0`, `psutil 7.1.3`, `httpx 0.28.1`
- **Missing:** `torchvision`, `torchaudio`, `websockets`, `pytest`, `onnxruntime`, `timm`, `TTS` / `kokoro` / `piper` / `speechbrain`

### Workspace Structural Notes
- Root contains active source (`index.html`, `src/`, `ml/`, `tests/`, `supabase/`, `.env.local`).
- **Residual artifact directories:** A nested `comics/` folder contains an earlier snapshot of `src/`, `ml/`, `index.html`, and `package.json`, alongside a ~75 MB `Git-2.56.1.2-64-bit.exe` installer and `client_secret_*.json` (`.gitignore` excludes secrets and checkpoints).

---

## 2. Classification Matrix (Honest Technical Reality)

| Component / File | Status | Actual Behaviour Observed in Code | Gaps / Issues |
| :--- | :--- | :--- | :--- |
| **Comic Reader App Shell & State** (`src/ui/appController.ts`, `src/library/libraryStore.ts`, `src/ingestion/*`) | **Working** | Multi-format ingestion (`CBZ`, `CBT`, `EPUB`, `HTML/XHTML`, images via `fflate` & TAR offset indexer), `localStorage` persistence, Supabase sync, `Static`/`Dynamic` bubble streaming (`src/engine/bubbleRenderer.ts`), native-resize panel framing (`src/engine/flowGraph.ts`). | All JS/TS tests pass (`15/15` last observed); no Studio IDE views exist. |
| **2D Heuristic Panel & Bubble Finder** (`src/engine/panelDetector.ts`) | **Working (Heuristic)** | Border-median flood fill + BFS connected components + recursive X-Y cut + bright paper bubble clustering (`O(W*H)`). | Pure CV heuristic — not learned ML; struggles on borderless/dark-gutter comic pages unless trained vision detections are used. |
| **OCR Pipeline** (`ml/win_ocr.ps1`, `vite.config.ts` `/api/ocr-page`, `ml/server.py` `/ocr-page`, `src/engine/bubbleOcr.ts`) | **Incomplete / Platform-Locked** | Builds a 2x contact sheet of bubble crops and shells out to `powershell.exe` + WinRT `Windows.Media.Ocr`. `bubbleOcr.ts` estimates basic stroke weight/slant & regex emotion (`classifyBubbleEmotionAndKind`). | Fails in `vite preview` or static builds without `vite` dev middleware or `ml/server.py`; fails on non-Windows; misses dark-background/stylized comic fonts; emotion/kind logic is hardcoded regex (`classifyBubbleEmotionAndKind`). |
| **ML Model 1/3 Vision Detector** (`ml/model.py` `DepthwiseSeparableFPNDetector`, `ml/dataset.py`, `ml/checkpoints/comic_detector.pt`) | **Synthetic Demo Only** | Tiny 16×16 FPN grid (~187 KB checkpoint) trained 4 epochs on `36` procedurally drawn colored boxes (`render_synthetic_comic_page`). | Zero real comic page training, zero validation metrics (mAP/IoU/F1), zero character Re-ID embeddings; bypassed in `ml/server.py` `/detect` by OpenCV fallback `_opencv_panel_fallback`. |
| **ML Model 2 Dialogue Attributor & Process-3 Classifier** (`ml/dialogue_attributor.py`, `ml/model.py` `BubbleEmotionTransferClassifier`) | **Synthetic Demo Only** | `CharacterDialogueMatcher` (7 KB `.pt`) trains on 160 generated `(dx, dy)` tuples with 2 static strings. Text classifier hashes MD5 3-grams over `21` hardcoded sentences (`build_process3_corpus`). | Never trained or evaluated on real annotated comic transcripts (no CER/WER/speaker F1/reading-order eval). Frontend `renderActiveContext()` uses Euclidean distance rather than Model 2 inference. |
| **ML Model 3 Audio Emotion Adapter** (`ml/voice_emotion_model.py`, `ml/checkpoints/voice_emotion_converter.pt`) | **Synthetic Demo Only** | `ParagraphEmotionAdapter` (8 KB `.pt`) trains on Gaussian noise around `7` hardcoded 6D vectors (`EMOTION_PROTOTYPES`) predicting `5` hardcoded DSP constants (`TARGET_STYLE_TRANSFORMS`). | Not speech synthesis; trained on zero real audio files (`WAV`/`FLAC`). `ml/server.py` `/voice-analyze` is a pure stub echo returning JSON without embedding extraction. |
| **Browser Audio Playback** (`src/audio/derivedVoiceEngine.ts`, `src/audio/voiceProcessor.ts`) | **Experimental / Misnamed** | High-pass noise gate (`removeBackgroundNoise`), voiced slice detection, `WaveShaperNode` grit & `playbackRate` pitch shifts (`computeEmotionStyleTransform`). | **Does NOT generate speech from text** — replays/chops user recording slices. Generated `URL.createObjectURL` blobs vanish on page reload (`loadSavedVoiceMetadata` loses audio buffers). |
| **Voice Bank Isolation** (`src/library/libraryStore.ts`, `src/audio/derivedVoiceEngine.ts`) | **Broken wrt Spec** | Stores `voices: CustomVoiceProfile[]` and `panelflow.voicebank.meta.v1` globally across all comics (`resolveCachedEmotionProfile` matches solely by `emotion`). | Violates per-comic isolation requirement: "Character 1" / emotions in Comic A collide with or leak into Comic B. |
| **Visual ML Studio** (`Dashboard`, `Dataset Manager`, `Model Explorer`, `Training Studio`, `Live Monitor`, `Evaluation Lab`, `Experiments`, `Code Studio`, `Agent`, `Registry`) | **Missing** | None of the 11 Studio IDE workspaces, SQLite experiment store, training job queue, WebSocket/SSE streamer, hardware monitor UI, Monaco editor, or AI Engineering Agent exist yet. | Full greenfield build required alongside preserved comic reader. |

---

## 3. Detailed Investigation of Existing Problems

1. **Synthetic Data Illusion:** All 4 `.pt` checkpoints under `ml/checkpoints/` were produced in ~1 second from synthetic shapes or hardcoded 21–252-row tables. Reported training losses (`0.1510`, `0.0011`, `0.4294`) reflect memorization of synthetic loops, not comic generalization.
2. **Audio vs Genuine Text-to-Speech:** Because `derivedVoiceEngine.ts` re-allocates slices of the uploaded waveform, arbitrary comic text (e.g., `"The reactor is destabilizing!"`) sounds like choppy syllables from whatever sentence the user originally read. Genuine TTS requires a real acoustic text-to-speech synthesis model conditioned on speaker embeddings + expressive delivery, without paid APIs. *(Available local libs: `transformers 4.57.3`, `soundfile 0.13.1`, `librosa 0.11.0`, `scipy 1.16.3`; can load local SpeechT5 / VITS / FastSpeech-style HuggingFace models or clean speaker-conditioned synthesizer pipelines offline once cached, clearly distinguishing pretrained TTS readiness vs acoustic adaptation baseline).*
3. **Frontend Hardcoding & Missing Inference Integration:** `.env.local` leaves `VITE_ML_VISION_ENDPOINT` and `VITE_ML_VOICE_ANALYZE_ENDPOINT` unset; `ml/server.py` was disconnected during normal Vite usage except for `/api/ocr-page`.
4. **Tests:** `tests/` covers TS sanitization, archive indexing, offline `LibraryStore`, bubble streaming, and `ml/test_ml.py` verifies forward passes on synthetic samples. There are **no** tests for real dataset validation, mAP/IoU/CER/WER calculations, SQLite persistence, job lifecycle controls (start/pause/resume/stop), or per-comic Voice Vault isolation.
