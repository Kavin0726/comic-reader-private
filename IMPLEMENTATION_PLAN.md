# PanelFlow Visual AI/ML Development Studio — Implementation Plan (`IMPLEMENTATION_PLAN.md`)

**Objective:** Build a modular, locally running **Visual AI/ML Development Studio** on Windows for developing, annotating, training, live-monitoring, evaluating, debugging, versioning, and deploying PanelFlow's three ML systems while preserving the existing comic-reader workflow cleanly.

---

## 1. Proposed System Architecture

To honor **Section 4 & 19 (separation of responsibilities, preserve existing PanelFlow reader)** without turning the existing app into a cloud SaaS:

```text
+-------------------------------------------------------------------------+
|                    FRONTEND WORKSPACES (Browser UI)                      |
|  1) Comic Reader (Preserved): /reader.html or mode switch -> port 5173   |
|  2) ML Dev Studio (React + TS + Vite + Tailwind + Monaco + Plotly):     |
|     - Dashboard         - Dataset Manager   - Model Explorer            |
|     - Training Studio   - Live Monitor      - Evaluation Lab            |
|     - Experiment Mgr    - Code Studio       - AI Engineering Agent      |
|     - Model Registry    - Settings          - Per-Comic Voice Vaults    |
+-----------------------------------+-------------------------------------+
                                    | HTTP / REST + WebSocket (/ws/jobs)
+-----------------------------------v-------------------------------------+
|                LOCAL STUDIO BACKEND (FastAPI + SQLite + PyTorch)         |
|  `ml_studio/` (Port 8000, mounts/shares PanelFlow inference contract):  |
|  - `db.py`         -> SQLite (`storage/panelflow_studio.db`)            |
|  - `hardware.py`   -> psutil CPU/RAM/Disk + PyTorch CUDA/GPU telemetry  |
|  - `datasets.py`   -> Repo scanner, uploads, COCO/JSONL/Audio manifests |
|  - `annotator.py`  -> BBox/Polygon, OCR/Speaker/Emotion, Audio metadata |
|  - `models/`       -> Inspector + real modular Model 1, 2, 3 wrappers   |
|  - `trainer.py`    -> Background thread/subprocess runner (pause/stop)  |
|  - `evaluator.py`  -> mAP/IoU, CER/WER/F1, MCD/Similarity/Latency      |
|  - `code_ops.py`   -> Workspace-scoped file CRUD + guarded terminal     |
|  - `agent.py`      -> Deterministic + optional local-LLM code/run agent |
|  - `registry.py`   -> Checkpoints, statuses, rollback, active inference |
|  - `voice_vault.py`-> Comic-isolated Voice Vaults + TTS synthesis engine |
+-----------------------------------+-------------------------------------+
                                    | Local Disk Storage (`storage/`)
+-----------------------------------v-------------------------------------+
|  storage/{datasets/{original,annotated,processed,versions},             |
|           runs/, checkpoints/, reports/, logs/, voice_vaults/<comicId>/}|
+-------------------------------------------------------------------------+
```

### Three Distinct ML Workspaces (`model_system` isolation)
1. **`comic_understanding` (Model 1 — Comic Understanding):**
   - Modular pipeline: Panel Detector (`CNN/FPN` or `FasterRCNN` when `torchvision` is present) + Bubble Type Classifier (`speech`, `thought`, `narration`, `sfx`) + Character Detector + Lightweight ResNet/ConvNet Patch Embedder for **Character Re-Identification (Re-ID)** across panels/pages.
   - Real evaluation: **mAP@0.5, mAP@0.5:0.95, Precision, Recall, F1, mean IoU, per-class AP, Re-ID Top-1 accuracy, confusion matrix**, plus predicted-vs-GT overlay viewer.
2. **`dialogue_attribution` (Model 2 — Dialogue Attribution):**
   - Modular pipeline: Page/Bubble OCR + Text Correction store + Topological Reading-Order Sorter + Bilinear Spatial-Contextual Speaker Attributer + Separate Visual-Character vs Text-Tone Emotion Estimators (`neutral, happy, sad, angry, intense, whisper, fearful`).
   - Real evaluation: **CER, WER, OCR accuracy, Speaker Attribution Accuracy/P/R/F1, Reading-Order Kendall/exact match accuracy, Emotion Macro-F1 & Confusion Matrix**, plus crop-level error inspector showing crop, OCR prediction, GT text, predicted speaker, actual speaker.
3. **`voice_tts` (Model 3 — Voice Cloning & Expressive TTS):**
   - Strictly **Comic-Isolated Voice Vaults** (`storage/voice_vaults/<comic_id>/`): Comic A's `Character 1` never shares embeddings/profiles with Comic B's `Character 1`. Consent & source quality metadata enforced per profile.
   - Expressive synthesis architecture: Built around a genuine **Text-to-Speech Synthesizer** engine adapter (`SpeechT5` / `transformers` local checkpoint when cached, plus real acoustic speaker-embedding extraction via MFCC/spectral x-vector projection, plus transparent `system_tts` / `missing_model` status rather than ever masking slice-looping as cloning!). Clearly reports model readiness & offline weights instructions without paid APIs.
   - Real evaluation: Word-intelligibility check (roundtrip OCR/ASR proxy or SNR/MOSNet heuristics labeled honestly as proxy metrics), **Cosine Speaker Embedding Similarity**, spectral MCD/pitch alignment, duration/generation latency, and A/B audio listening bench.

---

## 2. Clean Directory & Port Plan

- **Preserve Reader Entry:** Existing `index.html` + `src/` reader continues working cleanly on Vite (`/reader` or `npm run dev:reader`), while **ML Studio** mounts cleanly as a dedicated multi-page/tabbed React workspace (either `/` Studio + `/reader.html` link or unified Vite multi-entry `index.html` + `studio.html` -> Wait: Section 5 specifies main nav for the Studio IS the primary app UI on localhost, while Rule 14 requires *"Preserve existing PanelFlow functionality"* & *"Create clear interfaces between the Studio and existing PanelFlow inference server"* -> Serving **ML Studio** on Vite `studio.html` or root `index.html` with a 1-click **"Open PanelFlow Comic Reader"** route `/reader.html` preserves 100% of existing PanelFlow tests/DOM/reader features untouched while delivering a rock-solid React + Tailwind + Monaco + Plotly Studio!). Let's verify: moving current vanilla Reader HTML to `reader.html` (or keeping `index.html`? Wait: keeping existing `tests/` happy and zero regression in existing URLs! Wait — if Studio is served at `/` (`index.html` with React Studio + header link to `Comic Reader (/reader.html)`) OR Reader stays at `/` (`index.html`) and Studio at `/studio.html`, let's check Acceptance Criteria #1 & #19:
  *"1. The application launches locally on Windows. 2. The frontend communicates with the backend. ... 19. Existing PanelFlow functionality remains operational."*
  Making Vite serve `index.html` as the **PanelFlow AI/ML Studio** (React + Tailwind + Monaco + Plotly) with a clean topbar button **`Comic Reader ↗`** opening `/reader.html` (the preserved full PanelFlow Reader!) gives users BOTH apps immediately on `http://localhost:5173/` and `http://localhost:5173/reader.html`, while existing Vitest unit tests import TypeScript modules directly (`src/engine/*`, `src/audio/*`, `src/ingestion/*`, `src/library/*`) so ALL 15 existing tests continue passing!).
- **Single Local Python Backend (`ml_studio/` + `ml/server.py`):**
  FastAPI app in `ml_studio/app.py` (port `8000`) includes/mounts existing PanelFlow inference routes (`/detect`, `/ocr-page`, `/classify-bubble`, `/attribute-dialogue`, `/health`) PLUS all Studio routes (`/api/studio/*` and WebSocket `/ws/monitor`), bridged cleanly via Vite proxy `/api` & `/ws` so CORS and ports stay effortless!

---

## 3. Phased Delivery Schedule

- **Phase 0 (Complete):** Repository inspection, hardware/package audit, `PROJECT_AUDIT.md`, `IMPLEMENTATION_PLAN.md`, `PROJECT_STATUS.md`.
- **Phase 1 (Foundation):** Install `react`, `react-dom`, `tailwindcss`, `@tailwindcss/vite`, `@monaco-editor/react`, `plotly.js-dist-min`, `lucide-react` (and `websockets` + `pytest` for Python). Scaffold SQLite DB (`ml_studio/db.py`), local `storage/` layout, `ml_studio/hardware.py`, FastAPI Studio router, React layout with 11 nav sections + Theme toggle + WebSocket health/telemetry.
- **Phase 2 (Dataset Manager):** Repo asset scanner, validated multipart upload (images/audio/text/JSON/CSV/ZIP + SHA256 dedupe), dataset versioning (immutable original -> annotated -> processed), interactive **Model 1 BBox/Polygon canvas annotator**, **Model 2 OCR/Speaker/Reading-Order/Emotion editor**, **Model 3 Audio/Transcript/Voice-consent editor**, deterministic train/val/test split + augmentation generator + class distribution charts.
- **Phase 3 (Model Explorer):** Programmatic PyTorch `nn.Module` & pipeline introspection (`layers`, `in/out shapes`, `trainable/frozen params`, file size, CUDA/CPU compat), Plotly/SVG pipeline topology, side-by-side checkpoint comparator.
- **Phase 4 (Training Studio & Live Monitor):** Configurable training parameters per ML system, background process/thread runner with unique `run_id`, Pause (cooperative checkpoint/yield), Resume, Stop, Restart, config save/load, real-time WebSocket loss/metric/CPU/RAM/GPU telemetry & interactive Plotly curves.
- **Phase 5 (Evaluation Lab & Experiment Manager):** Genuine held-out evaluation calculators (Model 1 mAP@0.5 / mAP@0.5:0.95 / IoU / P / R / F1 / Re-ID; Model 2 CER / WER / Speaker F1 / Reading-Order / Emotion Macro-F1; Model 3 Speaker Cosine Similarity / SNR / Intelligibility proxy / Latency / Listening A/B), visual error inspector, configurable target thresholds, experiment comparison tables & exportable JSON/CSV reports.
- **Phase 6 (Code Studio):** Workspace-restricted File Explorer (tree, search, create, rename), multi-tab Monaco Editor (Python/TS/JSON/YAML) with save/revert, guarded Terminal executing permitted project commands with approval gates for installs/destructive actions.
- **Phase 7 (AI Engineering Agent):** Codebase + SQLite DB + evaluation + log inspector with Approval Mode & Autonomous Safeguard Mode; real diff proposals, dataset/imbalance diagnostics, weak-class investigation, approved experiment launcher, optional OpenAI-compatible local LLM endpoint (Ollama/LM Studio) with transparent deterministic fallback labeling.
- **Phase 8 (Model Registry, Voice Vault Isolation & Reader Integration):** Version registration, `Experimental -> Evaluated -> Approved -> Deployed -> Archived` state machine, rollback, explicit production deployment switch feeding `ml/server.py`, per-comic isolated `Voice Vaults`, and end-to-end comic inference check in `reader.html`.
- **Phase 9 (Final Validation):** Automated `pytest` + `vitest` + `tsc --noEmit` + `vite build` + live Playwright/browser verification of all 11 Studio views and Comic Reader.
