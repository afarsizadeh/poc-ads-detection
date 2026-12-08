# Slotcast

Demo for **broadcast ad detection and blue-slot replacement**.

The studio plays a local live reel. Tears of Steel, Big Buck Bunny, and the BipBop test are downloaded, joined, and broadcast as one continuous HLS loop. Every 30 seconds includes at least 5 seconds of advertisement, and each loop places those breaks again at random. Every **2 seconds** a frame from the live edge is sent to **[Julia 2](https://huggingface.co/SupersonicLabs/Julia-2)** (`SupersonicLabs/Julia-2`). The picture you watch is 10 seconds behind that edge. Ranges marked as ads open a **blue replacement screen**. A graph keeps Julia’s score for each 2-second sample.

## Stack

- **Frontend:** Vite + React + TypeScript + hls.js  
- **Backend:** FastAPI — downloads Julia 2 (int4 by default), serves decide API  
- **Model:** [SupersonicLabs/Julia-2](https://huggingface.co/SupersonicLabs/Julia-2)

## Quick start

From the project root, one command installs anything missing and starts the API and the studio together. Ctrl+C stops both.

```bash
npm run dev
```

Open [http://127.0.0.1:5173](http://127.0.0.1:5173) → **Open the studio**.

The first run creates `backend/.venv`, installs Python packages (including CPU PyTorch), and installs the frontend. Julia 2 downloads in the background after the API starts; progress shows in the studio.

While Julia 2 downloads, the API falls back to a light visual **heuristic** so the loop still runs. When status is `ready`, frames use the real model.

### Environment

| Variable | Default | Meaning |
| --- | --- | --- |
| `JULIA2_DIR` | `../models/Julia-2` | Local model folder |
| `JULIA2_PRECISION` | `int4` | `int4` / `int8` / `bf16` |
| `AD_THRESHOLD` | `0.70` | Default probability to open an ad slot (the studio slider overrides it) |

## Live reel

The channel is generated on this machine (`/api/live/playlist.m3u8`), not played from the public playlists directly. The first start downloads about a minute of each film, so [ffmpeg](https://ffmpeg.org) has to be on your PATH (`brew install ffmpeg`). Until those files are ready, the reel holds on a local slate, then loops the films with a new ad layout every pass.

## Demo streams

Same-origin HLS, so canvas capture can reach Julia 2.

- Slotcast live — the local reel

## Product note

This is a **frontend + local inference demo**, not a production splice engine. Real cable ingest, SCTE-35, and legal rights are out of scope.
