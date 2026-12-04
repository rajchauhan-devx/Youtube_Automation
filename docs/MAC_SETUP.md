# MacTube Studio — macOS Setup

The studio runs on macOS with Node.js 22 and FFmpeg. Install Playwright Chromium for browser-driven tools, and configure Google Cloud Application Default Credentials for Google-backed scripts and narration.

## 1. Configured Services & Tools on This Mac

| Component | Configuration on This Mac |
| --- | --- |
| **Platform Guard** | Enforced `process.platform === 'darwin'` in `server/src/index.ts`, `"os": ["darwin"]` in `package.json` and `server/package.json` |
| **Node.js** | `.nvmrc` set to `22` (works with `hyperframes`, `concurrently`, and `puppeteer-core`) |
| **Google Cloud ADC** | `GEMINI_USE_ADC=true` and `GOOGLE_CLOUD_PROJECT` set to your billing project. ADC uses Google Cloud SDK credentials by default. |
| **LLM (Scripts & Motion Editing)** | Vertex AI Gemini (`gemini-3.6-flash` / `gemini-2.5-flash`) via ADC |
| **Image Generation** | Vertex AI Gemini Image (`gemini-2.5-flash-image`) via ADC (`server/src/services/google-image.ts`) |
| **Narration (TTS)** | `TTS_PROVIDER=google` — Google Cloud Chirp 3 HD Hindi & English voices (`server/src/services/google-tts.ts`) |
| **Background Music** | **Free To Use Music API** (`api.freetouse.com/v3`, zero-auth, auto-adds required artist credit to YouTube descriptions) + built-in FFmpeg ambient tracks |
| **FFmpeg / FFprobe** | `/opt/homebrew/bin/ffmpeg` and `/opt/homebrew/bin/ffprobe` |
| **Blender 3D** | `/Applications/Blender.app/Contents/MacOS/Blender` |
| **Browser (Motion Rendering & Flow)** | `npm exec --prefix server -- playwright install chromium` |

## 2. Running & Verifying

```bash
# Select the project's Node.js version if you use nvm
nvm use

# Install both locked dependency sets from the repository root
npm ci
npm ci --prefix server

# Build all workspace packages, frontend, and server
npm run build:all

# Run the compiled studio on http://127.0.0.1:3001
npm start

# Use this command instead when developing with Vite
npm run dev

# Inspect full setup diagnostics
curl -s http://localhost:3001/api/setup
```

Set a custom `PORT` in `server/.env` when port 3001 is occupied. The development proxy and production server use that setting. To verify the built studio with isolated workspace data, run `npm run test:startup` after building.

## 3. Optional Features (Not Installed by Default)

- **Google Flow / Flow Music Login** (for Flow video & Flow music generation):
  ```bash
  npm run flow:login
  npm run flow:music:login --prefix server
  ```
- **Local ComfyUI + ACE-Step Music**: Install ComfyUI locally and set `COMFYUI_PATH` / `COMFYUI_PYTHON` in `server/.env`.
- **MuseTalk Presenter**: Run `npm run setup:presenter` (creates `MuseTalk-Demo/.venv`).
- **Word Alignment Service**: Run `npm run setup:alignment` (creates `services/alignment/.venv`).

## 4. Re-authenticating Google Cloud SDK ADC

If Google Cloud credentials ever expire:

```bash
~/google-cloud-sdk/bin/gcloud auth application-default login
gcloud config set project YOUR_PROJECT_ID
```
