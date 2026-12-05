# PanelFlow — Off-The-Grid Comic, Manga & Manhua Reader

Studio-grade comic, manga, and manhua reader built with Vite + TypeScript + Modern HTML/CSS and a PyTorch Transfer-Learning ML pipeline. Designed around **2D panel/character/bubble detection**, **in-page highlighted word bubbles (20–50 ms dynamic reveal or static)**, **multi-lingual reading**, and **user-derived emotion voice playback (zero AI voice)**.

## Key Features
- **Brutalist Editorial Zine UI (`index.html`, `src/styles/main.css`):**
  - Rotary prize-wheel/flip-calendar hero (`COMIC | TOONS | MANGA | MANHUA | CARTOON`).
  - 5-second vanishing welcome vignette displaying active catalog issue count.
  - Progressive lit apartment window that brightens smoothly with reading session duration.
  - Tilted taped comic cover previews, torn-paper edge divider, crinkled dark `PANEL FLOW` footer, and Pro Tonal Filters (`Full Colour`, `Noir / Sin City`, `Manga Screentone`, `Ligne Claire`).
  - Interactive **65-Concept Comic & Manga Craft Studio** checklist (`src/ui/craftCatalog.ts`).
- **2D Panel, Character & Bubble Vision Engine (`src/engine/panelDetector.ts`, `src/engine/flowGraph.ts`):**
  - $O(W \cdot H)$ adaptive border-median gutter masking + 2D connected-component labeling + recursive X-Y cut fallback + inset deduplication.
  - Enclosed `word`, `thought`, and `emotional` bubble detection plus character salience boxes inside panels.
  - Topological vertical-overlap band sorting for asymmetrical LTR (Comics), RTL (Manga), and Vertical (Manhua) layouts.
  - Optional fusion with `VITE_ML_VISION_ENDPOINT`.
- **Highlighted In-Page Bubbles (`src/engine/bubbleRenderer.ts`):**
  - Renders localized `word`, `thought`, `emotional`, and `sfx` containers directly over the comic page with active focus highlighting in both **Static** and **Dynamic (20–50 ms)** modes.
- **Zero-AI User Voice Vault (`src/audio/voiceProcessor.ts`, `src/audio/derivedVoiceEngine.ts`):**
  - Live microphone recording (`MediaRecorder`) and audio file upload tagged by character and **emotion** (`sad`, `happy`, `angry`, `intense`, `naughty`, `whisper`, `neutral`).
  - $O(S)$ 80 Hz high-pass filter, noise gate, voiced-slice segmentation, and acoustic terminology extraction.
  - Cached emotion samples automatically reuse across Comic 1, Comic 2, Comic 3+ without prompting again and without any AI TTS (`window.speechSynthesis` is never used).
- **Transfer-Learning ML Pipeline (`ml/`):**
  - `ml/model.py`: 7-class detector (`panel`, `character`, `dialogue_bubble`, `thought_bubble`, `emotional_bubble`, `sfx`) supporting pretrained MobileNetV3-FPN (`torchvision`) or lightweight `DepthwiseSeparableFPNDetector`, plus Process-3 `BubbleEmotionTransferClassifier`.
  - `ml/dataset.py`, `ml/train.py`, `ml/server.py`, `ml/test_ml.py`.

## Auth, Database & ML Endpoint Setup (`.env.local`)
1. Copy `.env.example` to `.env.local` and configure Supabase/Google OAuth2 and optional endpoints:
   - `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_AUTH_PROVIDER=google`, `VITE_OAUTH_REDIRECT_URI`
   - `VITE_ML_VISION_ENDPOINT=http://localhost:8000/detect`
   - `VITE_ML_VOICE_ANALYZE_ENDPOINT=http://localhost:8000/voice-analyze`
   - `VITE_FORMAT_CONVERTER_URL` (for server-converted `CBR`, `CB7`, `PDF`, `MOBI`, `AZW`, `AZW3`, `KFX`)
2. Provision schema via [supabase/migrations/202612050001_initial_schema.sql](file:///c:/Users/Kavin/Downloads/Comic%20Reader/supabase/migrations/202612050001_initial_schema.sql).

## Commands
```sh
# Web app
npm install
npm test
npm run build
npm run dev

# Python ML training & inference server
pip install -r ml/requirements.txt
python -m ml.train --epochs 3 --samples 36
python -m unittest ml/test_ml.py
uvicorn ml.server:app --port 8000
```
