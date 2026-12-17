# LRC Cards (`chlorofil-lrc-player`)

[![CI](https://github.com/sibasankar17/chlorofil-lrc-player/actions/workflows/ci.yml/badge.svg)](https://github.com/sibasankar17/chlorofil-lrc-player/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A lyrics-first music player and word-level lyric synchronization studio for [Navidrome](https://www.navidrome.org/), built as card types on the [ChloroFilOS](https://github.com/chlorofil-os/chlorofil) framework (`@chlorofil-os/core` and `@chlorofil-os/react`).

Every library, album, song, lyric sheet, lyric line, playlist, queue, stage, and sound rack lives as cards in a shared synced workspace tree.

## Features

- **Navidrome integration**: browse albums and songs via the Subsonic / OpenSubsonic API, stream original audio with range seeking, import and save playlists, scrobble, and sign in with salted MD5 tokens kept only in the browser.
- **Line & word-level lyric studio**:
  - Fetch existing lyrics from Navidrome or [LRCLIB](https://lrclib.net/), or paste raw text.
  - Tap-stamp lines against the live playhead (`Enter` / button), bulk shift or clear timestamps, and edit lines inline.
  - Run automated word-level forced alignment (`lrc-align`, Demucs vocal stem + Meta MMS-300M CTC) and review low-confidence words on an interactive vocal/mix/music waveform editor.
  - Publish enhanced `.lrc` sidecar files directly beside your library audio files.
- **Stage & visualizers**: 15 real-time HTML Canvas 2D and projected 3D audio-reactive scenes (`bars`, `radial`, `ridge`, `spectro`, `scope`, `stereo`, `space3d`, `fireworks`, `tunnel`, `terrain`, `globe`, `vortex`, `helix`, `constellation`, `instruments`) paired with 14 animated lyric transition styles and an OLED dark mode.
- **Audio DSP & playback**: 10-band equalizer, low-pass/high-pass filter, playback speed, A–B loop, sleep timer, ReplayGain loudness normalization, gapless preload, and mix / karaoke / vocals-only switching from separated Demucs stems.
- **Acoustic & melodic sorting**: classify tracks by frequency zone, Camelot key, BPM, brightness, texture, dynamics (`lrc-analyze`), and Hindustani raag / swara similarity (`lrc-raag`) on a drag-and-drop Sorter board.
- **Multi-device companion sync**: share the workspace across tabs and devices via the L0–L3 ChloroFilOS backend (`backend/lrc-backend.mjs`) and follow live playhead, seek, and audio-motion frames over SSE and WebSocket (`serve.py`).

## Repository Layout

| Path | Purpose |
| --- | --- |
| `app/` | React + TypeScript frontend (`@chlorofil-os/core`, `@chlorofil-os/react`, Tailwind CSS, Vite) and Playwright end-to-end suite (`app/e2e/`) |
| `backend/lrc-backend.mjs` | Self-contained Node workspace backend implementing ChloroFilOS L0–L3 (document, tree, sync pull/push, SSE stream, export/import) with atomic JSON persistence |
| `serve.py` | Python HTTP/SSE/WebSocket service for word alignment, Demucs stems, waveform peaks, acoustic/raag analysis, `.lrc` publishing, and companion playhead/motion relay |
| [align/](align/README.md) | Python CLI toolkit (`lrc-align`, `lrc-transcribe`, `lrc-realign`, `lrc-export`, `lrc-analyze`, `lrc-peaks`, `lrc-stems`, `lrc-raag`) |

## Requirements

- **Node.js >= 24**
- **Python 3.12** (CPU inference works out of the box via PyTorch CPU wheels)
- A running **Navidrome** server (recommended: *Report Real Path* enabled if filenames differ from track titles)

## Quick Start

### 1. Workspace backend (`backend/`)

```bash
node backend/lrc-backend.mjs --store ./store/workspaces --port 4011
```

### 2. Audio & alignment service (`serve.py` + `align/`)

Set up the Python environment once:

```bash
cd align
uv venv --python 3.12
uv pip install -r requirements.txt
uv pip install --no-deps -e .
```

Start the service pointing at your Navidrome music library:

```bash
python3 serve.py --music /path/to/music --port 8765
```

Useful options:
- `--store <dir>` (default `./store`): caches, line files, analysis, peaks, and stems.
- `--stems <dir>` (default `<store>/stems`): directory for separated `vocals.mp3` and `no_vocals.mp3`.
- `--publish-spool <dir>`: optional spool mode when `--music` is mounted read-only; by default, Publish writes `<song>.lrc` directly beside the audio file.
- `--static <dir>`: optionally serve a built `app/dist/` bundle directly when not using a reverse proxy.

### 3. Frontend app (`app/`)

Copy `app/.env.example` to `app/.env` if your Navidrome, service, or backend URLs differ from `127.0.0.1`, then install and run Vite:

```bash
cd app
npm install
npm run dev
```

Open `http://127.0.0.1:9100/lrc/` (Vite proxies `/rest`, `/lrc-api`, `/lrc-api/chlorofil`, and `/lrc-stems` to Navidrome, `serve.py`, and `lrc-backend.mjs`).

For a production deployment, build `app/` (`npm run build`) and serve `app/dist/` under `/lrc/` behind a reverse proxy (e.g. nginx or Caddy) routing:
- `/rest/` → Navidrome
- `/lrc-api/chlorofil/` → `lrc-backend.mjs` (strip `/lrc-api/chlorofil` prefix)
- `/lrc-api/` → `serve.py` (rewrite `/lrc-api/` to `/api/`, with SSE buffering off and WebSocket upgrade for `/lrc-api/motion/ws`)
- `/lrc-stems/` → `serve.py` (or directly from the stems directory)

## Checks & Tests

Frontend (from `app/`):

```bash
npm run check          # eslint, prettier check, tsc -b, vite build
npm run test:migrate   # workspace migration and album grouping reducer checks
npm run test:e2e       # Playwright Chromium end-to-end suite against fixture servers
```

Python `lrc-raag` suite (from `align/`):

```bash
python -m unittest discover -s tests
```

## License

[MIT](LICENSE)
