"""
Slotcast decision API — downloads Julia-2 and scores broadcast frames every tick.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from PIL import Image

os.environ.setdefault("HF_HUB_DISABLE_XET", "1")

ROOT = Path(__file__).resolve().parent.parent
MODEL_DIR = Path(os.environ.get("JULIA2_DIR", ROOT / "models" / "Julia-2"))
REPO_ID = "SupersonicLabs/Julia-2"
PRECISION = os.environ.get("JULIA2_PRECISION", "int4")
AD_THRESHOLD = float(os.environ.get("AD_THRESHOLD", "0.70"))

app = FastAPI(title="Slotcast", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

_lock = threading.Lock()
_runtime: Any = None
_download: dict[str, Any] = {
    "status": "idle",  # idle | downloading | installing | ready | error
    "progress": 0.0,
    "downloaded_bytes": 0,
    "total_bytes": 0,
    "message": "Waiting to start",
    "error": None,
    "precision": PRECISION,
}


def _set_download(**kwargs: Any) -> None:
    with _lock:
        _download.update(kwargs)


def _get_download() -> dict[str, Any]:
    with _lock:
        return dict(_download)


def _model_ready_on_disk() -> bool:
    if not MODEL_DIR.exists():
        return False
    runtime_ok = (MODEL_DIR / "runtime" / "julia2" / "__init__.py").exists()
    # Real weight file required (an empty int4/ folder must not count)
    weight_candidates = [
        MODEL_DIR / PRECISION / "model.safetensors",
        MODEL_DIR / "model.safetensors",
    ]
    has_weights = any(p.is_file() and p.stat().st_size > 1_000_000 for p in weight_candidates)
    return runtime_ok and has_weights


WEIGHT_REL = f"{PRECISION}/model.safetensors"


def _weight_path() -> Path:
    return MODEL_DIR / WEIGHT_REL


def _partial_weight_bytes() -> int:
    """Bytes of the one weight file, not leftover partial copies from killed downloads."""
    final = _weight_path()
    if final.is_file():
        return final.stat().st_size
    cache = MODEL_DIR / ".cache" / "huggingface" / "download" / PRECISION
    best = 0
    if cache.is_dir():
        for path in cache.glob("*.incomplete"):
            try:
                best = max(best, path.stat().st_size)
            except OSError:
                pass
    return best


def _expected_weight_bytes() -> int:
    try:
        from huggingface_hub import HfApi

        info = HfApi().repo_info(REPO_ID, files_metadata=True)
        for sibling in info.siblings or []:
            if getattr(sibling, "rfilename", "") == WEIGHT_REL:
                return int(getattr(sibling, "size", 0) or 0)
    except Exception:
        pass
    final = _weight_path()
    if final.is_file():
        return final.stat().st_size
    return 1_158_507_770


def _prune_stale_partials() -> None:
    cache = MODEL_DIR / ".cache" / "huggingface" / "download" / PRECISION
    if not cache.is_dir():
        return
    for path in cache.glob("*.incomplete"):
        try:
            path.unlink()
        except OSError:
            pass
    lock = cache / "model.safetensors.lock"
    try:
        lock.unlink()
    except OSError:
        pass


def _watch_weight(stop: threading.Event, expected: int) -> None:
    while not stop.wait(0.6):
        if _get_download()["status"] != "downloading":
            break
        done = _partial_weight_bytes()
        total = expected or done or 1
        shown = min(done, total)
        _set_download(
            downloaded_bytes=shown,
            total_bytes=total,
            progress=min(0.9, shown / total),
            message=f"Downloading Julia-2 weights ({PRECISION})…",
        )


SUPPORT_FILES = (
    "trunk/config.json",
    "trunk/preprocessor_config.json",
    "trunk/video_preprocessor_config.json",
    "tokenizer/tokenizer.json",
    "tokenizer/tokenizer_config.json",
    "config.json",
)


def _fetch_support_files() -> None:
    from huggingface_hub import hf_hub_download

    for name in SUPPORT_FILES:
        dest = MODEL_DIR / name
        if dest.is_file() and dest.stat().st_size > 0:
            continue
        _set_download(status="downloading", progress=0.92, message=f"Fetching {name}…")
        hf_hub_download(repo_id=REPO_ID, filename=name, local_dir=str(MODEL_DIR))


def _install_and_load() -> None:
    import sys

    _fetch_support_files()
    # The published runtime version is "0.1.0-draft", which current setuptools
    # refuses to install. The package is plain Python, so put it on the path.
    runtime_path = str(MODEL_DIR / "runtime")
    if runtime_path not in sys.path:
        sys.path.insert(0, runtime_path)
    _set_download(status="installing", progress=0.97, message="Loading Julia-2 into memory…")
    _load_runtime()
    size = _weight_path().stat().st_size if _weight_path().is_file() else 0
    _set_download(
        status="ready",
        progress=1.0,
        downloaded_bytes=size,
        total_bytes=size,
        message="Julia-2 ready",
        error=None,
    )


def _download_model() -> None:
    from huggingface_hub import hf_hub_download

    _set_download(
        status="downloading",
        progress=0.02,
        message="Checking Julia-2 weights…",
        error=None,
    )
    try:
        expected = _expected_weight_bytes()
        final = _weight_path()
        complete = final.is_file() and final.stat().st_size >= int(expected * 0.99)
        if complete:
            _prune_stale_partials()
            _set_download(
                progress=0.9,
                downloaded_bytes=final.stat().st_size,
                total_bytes=final.stat().st_size,
                message="Weights already on disk",
            )
        else:
            _set_download(total_bytes=expected, downloaded_bytes=_partial_weight_bytes())
            stop = threading.Event()
            watcher = threading.Thread(target=_watch_weight, args=(stop, expected), daemon=True)
            watcher.start()
            try:
                hf_hub_download(
                    repo_id=REPO_ID,
                    filename=WEIGHT_REL,
                    local_dir=str(MODEL_DIR),
                )
            finally:
                stop.set()
            if not final.is_file() or final.stat().st_size < int(expected * 0.99):
                raise RuntimeError(f"Weight file incomplete: {final}")
            _prune_stale_partials()

        _install_and_load()
    except Exception as exc:  # noqa: BLE001
        _set_download(status="error", message="Download failed", error=str(exc))


def _load_runtime() -> None:
    global _runtime
    from julia2 import Runtime

    # Frames are images. Skip the audio tower so the CPU load stays smaller.
    _runtime = Runtime(
        str(MODEL_DIR),
        precision=PRECISION,
        device="cpu",
        modalities=("text", "image"),
    )


def ensure_model_async(*, force: bool = False) -> None:
    state = _get_download()
    if not force and state["status"] in ("downloading", "installing", "ready"):
        return
    if not force and _model_ready_on_disk() and _runtime is None:
        def load_only() -> None:
            try:
                _install_and_load()
            except Exception as exc:  # noqa: BLE001
                _set_download(status="error", message="Load failed", error=str(exc))

        threading.Thread(target=load_only, daemon=True).start()
        return

    if force or not _model_ready_on_disk():
        threading.Thread(target=_download_model, daemon=True).start()


class DecideRequest(BaseModel):
    image_base64: str = Field(..., description="JPEG/PNG data URL or raw base64")
    t: float = Field(..., description="Stream clock seconds")
    channel: str = "live"
    threshold: float | None = Field(None, ge=0.0, le=1.0, description="Ad cut-off from the studio panel")


class DecideResponse(BaseModel):
    t: float
    is_ad: bool
    probability: float
    confidence: float
    source: str  # minus | julia2 | heuristic
    latency_ms: float
    message: str


def _decode_image(payload: str) -> Image.Image:
    raw = payload
    if "," in raw and raw.strip().startswith("data:"):
        raw = raw.split(",", 1)[1]
    data = base64.b64decode(raw)
    img = Image.open(io.BytesIO(data)).convert("RGB")
    # Cap size for vision encoder
    max_side = 768
    w, h = img.size
    scale = min(1.0, max_side / max(w, h))
    if scale < 1.0:
        img = img.resize((int(w * scale), int(h * scale)), Image.Resampling.LANCZOS)
    return img


def _heuristic_decide(img: Image.Image) -> tuple[float, str]:
    """
    Fallback when the model is not loaded: rough visual cues often present in ads
    (high saturation / bright lower-third colour blocks). Demo-only.
    """
    small = img.resize((64, 36))
    pixels = list(small.getdata())
    n = len(pixels)
    bright = sum(1 for r, g, b in pixels if (r + g + b) / 3 > 200) / n
    sat = sum(1 for r, g, b in pixels if max(r, g, b) - min(r, g, b) > 80) / n
    # Lower band colour density
    lower = pixels[int(n * 0.7) :]
    lower_sat = sum(1 for r, g, b in lower if max(r, g, b) - min(r, g, b) > 90) / max(
        1, len(lower)
    )
    score = min(0.95, 0.15 + bright * 0.35 + sat * 0.3 + lower_sat * 0.35)
    return score, "heuristic"


def _julia_decide(img: Image.Image) -> tuple[float, float, str]:
    assert _runtime is not None
    result = _runtime.predict_questions(
        state=(
            "Live cable television frame captured from a continuous broadcast. "
            "Decide whether this frame belongs to a paid advertisement / commercial break "
            "rather than regular programme content (news, sports, drama, documentary, talk)."
        ),
        images=[img],
        questions={
            "is_ad": {
                "type": "noul",
                "instructions": (
                    "Is this frame part of a television advertisement or commercial break?"
                ),
            },
        },
    )
    answers = result.get("answers", result)
    ad = answers["is_ad"]
    p = float(ad.get("noul", ad.get("probability", 0.0)))
    conf = float(ad.get("confidence", abs(2 * p - 1)))
    return p, conf, "julia2"


# --- Minus v0.3 (TheGarageDev/Minus-v0.3): d1-omni-600M fine-tuned on real TV frames ---

MINUS_DIR = Path(os.environ.get("MINUS_DIR", ROOT / "models" / "Minus-v0.3"))
MINUS_REPO = "TheGarageDev/Minus-v0.3"
MINUS_FILES = ("*.json", "*.py", "model.safetensors", "LICENSE")
MINUS_WEIGHT_BYTES = 2_348_774_500
MINUS_SIZE = 320
MINUS_QUESTION = {"ad": {"type": "noul", "instructions": "Is this TV frame an advertisement?"}}

MODELS = {
    "minus": {"label": "Minus v0.3", "repo": MINUS_REPO},
    "julia2": {"label": "Julia 2", "repo": REPO_ID},
}
_active = os.environ.get("AD_MODEL", "minus") if os.environ.get("AD_MODEL", "minus") in MODELS else "minus"
_minus: Any = None
_minus_lock = threading.Lock()
_minus_state: dict[str, Any] = {
    "status": "idle",
    "progress": 0.0,
    "downloaded_bytes": 0,
    "total_bytes": MINUS_WEIGHT_BYTES,
    "message": "Waiting to start",
    "error": None,
    "precision": "fp32",
}


def _set_minus(**kwargs: Any) -> None:
    with _lock:
        _minus_state.update(kwargs)


def _minus_weight() -> Path:
    return MINUS_DIR / "model.safetensors"


def _minus_on_disk() -> bool:
    w = _minus_weight()
    return (
        w.is_file()
        and w.stat().st_size >= int(MINUS_WEIGHT_BYTES * 0.99)
        and (MINUS_DIR / "modeling_d1.py").is_file()
        and (MINUS_DIR / "config.json").is_file()
    )


def _minus_partial_bytes() -> int:
    if _minus_weight().is_file():
        return _minus_weight().stat().st_size
    best = 0
    cache = MINUS_DIR / ".cache" / "huggingface" / "download"
    if cache.is_dir():
        for path in cache.rglob("*.incomplete"):
            try:
                best = max(best, path.stat().st_size)
            except OSError:
                pass
    return best


def _load_minus() -> None:
    global _minus
    import torch
    from transformers import AutoModel

    _set_minus(status="installing", progress=0.97, message="Loading Minus v0.3 into memory…")
    model = AutoModel.from_pretrained(str(MINUS_DIR), trust_remote_code=True, dtype=torch.float32)
    model.eval()
    _minus = model
    size = _minus_weight().stat().st_size
    _set_minus(
        status="ready",
        progress=1.0,
        downloaded_bytes=size,
        total_bytes=size,
        message="Minus v0.3 ready",
        error=None,
    )


def _download_minus() -> None:
    try:
        if not _minus_on_disk():
            from huggingface_hub import snapshot_download

            _set_minus(status="downloading", progress=0.02, message="Downloading Minus v0.3…", error=None)
            stop = threading.Event()

            def watch() -> None:
                while not stop.wait(0.6):
                    done = _minus_partial_bytes()
                    _set_minus(
                        downloaded_bytes=done,
                        progress=min(0.9, done / MINUS_WEIGHT_BYTES),
                        message="Downloading Minus v0.3 weights…",
                    )

            threading.Thread(target=watch, daemon=True).start()
            try:
                snapshot_download(MINUS_REPO, local_dir=str(MINUS_DIR), allow_patterns=list(MINUS_FILES))
            finally:
                stop.set()
            if not _minus_on_disk():
                raise RuntimeError("Minus weights incomplete")
        _load_minus()
    except Exception as exc:  # noqa: BLE001
        _set_minus(status="error", message="Minus download or load failed", error=str(exc))


def ensure_minus_async(*, force: bool = False) -> None:
    with _lock:
        status = _minus_state["status"]
        if not force and status in ("downloading", "installing", "ready"):
            return
        _minus_state.update(status="downloading", progress=0.01, message="Starting Minus v0.3…", error=None)
    threading.Thread(target=_download_minus, daemon=True).start()


def _minus_decide(img: Image.Image) -> tuple[float, float, str]:
    import torch

    assert _minus is not None
    frame = img.resize((MINUS_SIZE, MINUS_SIZE), Image.Resampling.BILINEAR)
    with _minus_lock, torch.inference_mode():
        result = _minus.system_one(None, MINUS_QUESTION, images=[frame])
    ad = result["answers"]["ad"]
    p = float(ad["noul"])
    conf = float(ad.get("confidence", abs(2 * p - 1)))
    return p, conf, "minus"


def _status_for(name: str) -> dict[str, Any]:
    with _lock:
        state = dict(_minus_state if name == "minus" else _download)
    state.update(name=name, label=MODELS[name]["label"], repo=MODELS[name]["repo"])
    return state


def _ensure(name: str, *, force: bool = False) -> None:
    if name == "minus":
        ensure_minus_async(force=force)
    else:
        ensure_model_async(force=force)


@app.on_event("startup")
async def startup() -> None:
    from reel import start_reel

    start_reel()
    _ensure(_active)


@app.get("/api/health")
def health() -> dict[str, Any]:
    d = _status_for(_active)
    return {
        "ok": True,
        "model": d["status"],
        "active": _active,
        "precision": d["precision"],
        "threshold": AD_THRESHOLD,
    }


@app.get("/api/models")
def list_models() -> dict[str, Any]:
    return {"active": _active, "models": [_status_for(name) for name in MODELS]}


@app.post("/api/model/select")
def model_select(name: str) -> dict[str, Any]:
    global _active
    if name not in MODELS:
        raise HTTPException(404, f"Unknown model {name}")
    _active = name
    _ensure(name)
    return _status_for(name)


@app.get("/api/model/status")
def model_status() -> dict[str, Any]:
    return _status_for(_active)


@app.post("/api/model/start")
def model_start(force: bool = False) -> dict[str, Any]:
    if force and _active == "julia2":
        with _lock:
            _download.update(
                {
                    "status": "idle",
                    "progress": 0.0,
                    "message": "Restarting download…",
                    "error": None,
                }
            )
    _ensure(_active, force=force)
    return _status_for(_active)


@app.get("/api/model/progress")
async def model_progress() -> StreamingResponse:
    """SSE stream of download / load progress."""

    async def gen():
        ensure_model_async()
        last = None
        while True:
            state = _get_download()
            payload = json.dumps(state)
            if payload != last:
                yield f"data: {payload}\n\n"
                last = payload
            if state["status"] in ("ready", "error") and state["progress"] >= 1.0:
                break
            if state["status"] == "error":
                break
            await asyncio.sleep(0.4)

    return StreamingResponse(gen(), media_type="text/event-stream")


@app.post("/api/decide", response_model=DecideResponse)
def decide(body: DecideRequest) -> DecideResponse:
    t0 = time.perf_counter()
    try:
        img = _decode_image(body.image_base64)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, f"Invalid image: {exc}") from exc

    source = "heuristic"
    conf = 0.0
    cutoff = AD_THRESHOLD if body.threshold is None else body.threshold
    active = _active
    state = _status_for(active)
    runner = None
    if state["status"] == "ready":
        if active == "minus" and _minus is not None:
            runner = _minus_decide
        elif active == "julia2" and _runtime is not None:
            runner = _julia_decide
    if runner is not None:
        try:
            p, conf, source = runner(img)
        except Exception as exc:  # noqa: BLE001
            p, source = _heuristic_decide(img)
            conf = abs(2 * p - 1)
            msg = f"{MODELS[active]['label']} error, heuristic used: {exc}"
            latency = (time.perf_counter() - t0) * 1000
            return DecideResponse(
                t=body.t,
                is_ad=p >= cutoff,
                probability=round(p, 4),
                confidence=round(conf, 4),
                source=source,
                latency_ms=round(latency, 1),
                message=msg,
            )
    else:
        p, source = _heuristic_decide(img)
        conf = abs(2 * p - 1)

    latency = (time.perf_counter() - t0) * 1000
    is_ad = p >= cutoff
    return DecideResponse(
        t=body.t,
        is_ad=is_ad,
        probability=round(p, 4),
        confidence=round(conf, 4),
        source=source,
        latency_ms=round(latency, 1),
        message="ad" if is_ad else "programme",
    )


IPTV_CHANNELS = (
    {
        "id": "failarmy",
        "name": "FailArmy · IPTV",
        "url": "https://failarmy-international-nl.samsung.wurl.tv/playlist.m3u8",
        "note": "Samsung TV Plus, 24/7, server-side ads",
    },
    {
        "id": "jflgags",
        "name": "Just for Laughs Gags · IPTV",
        "url": "https://distributionsjustepourrire-justforlaughsgags-1-lu.samsung.wurl.tv/playlist.m3u8",
        "note": "Samsung TV Plus, 24/7, ad breaks marked with CUE-OUT",
    },
    {
        "id": "scares",
        "name": "Scares by Shudder · IPTV",
        "url": "https://d3pxo1qcgzxtxs.cloudfront.net/10005/99951349/hls/playlist.m3u8?ads.xumo_channelId=99951349",
        "note": "Xumo, 24/7, server-side ads",
    },
)


IPTV_PLAYLISTS = (
    ("kw", "Kuwait", "https://iptv-org.github.io/iptv/countries/kw.m3u"),
    ("ae", "UAE", "https://iptv-org.github.io/iptv/countries/ae.m3u"),
)
_playlist_cache: dict[str, tuple[float, list[dict[str, str]]]] = {}


def _playlist_channels(code: str, country: str, url: str) -> list[dict[str, str]]:
    """Parse an iptv-org country playlist; cached for an hour, stale copy kept if the fetch fails."""
    import re

    cached = _playlist_cache.get(code)
    if cached and time.time() - cached[0] < 3600:
        return cached[1]
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=8) as resp:
            text = resp.read().decode("utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        return cached[1] if cached else []

    out: list[dict[str, str]] = []
    info: str | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("#EXTINF"):
            info = line
        elif line and not line.startswith("#") and info:
            name = info.rsplit(",", 1)[-1].strip() or "Channel"
            logo = re.search(r'tvg-logo="([^"]*)"', info)
            genre = re.search(r'group-title="([^"]*)"', info)
            slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
            out.append(
                {
                    "id": f"{code}-{slug}-{len(out)}",
                    "name": name,
                    "url": line,
                    "group": country,
                    "logo": logo.group(1) if logo else "",
                    "note": f"{country} · {genre.group(1) if genre else 'IPTV'}",
                }
            )
            info = None
    _playlist_cache[code] = (time.time(), out)
    threading.Thread(target=_probe_channels, args=([ch["url"] for ch in out],), daemon=True).start()
    return out


_dead_channels: set[str] = set()


def _probe_channels(urls: list[str]) -> None:
    """Hide channels whose playlist does not answer, so switching never lands on a dead one."""
    from concurrent.futures import ThreadPoolExecutor

    def alive(url: str) -> bool:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.read(64).lstrip().startswith(b"#EXTM3U")
        except Exception:  # noqa: BLE001
            return False

    with ThreadPoolExecutor(8) as pool:
        for url, ok in zip(urls, pool.map(alive, urls)):
            if ok:
                _dead_channels.discard(url)
            else:
                _dead_channels.add(url)


from catalog import ensure_catalog, router as catalog_router  # noqa: E402

app.include_router(catalog_router)


@app.on_event("startup")
def _warm_playlists() -> None:
    ensure_catalog()

    def warm() -> None:
        for code, country, url in IPTV_PLAYLISTS:
            _playlist_channels(code, country, url)

    threading.Thread(target=warm, daemon=True).start()


@app.get("/api/streams")
def streams() -> dict[str, Any]:
    """The local demo reel, free 24/7 IPTV channels with real ad breaks, and country playlists."""
    from reel import REEL

    countries = [
        {
            "id": ch["id"],
            "name": ch["name"],
            "url": _tv_link(ch["url"]),
            "kind": "live",
            "note": ch["note"],
            "group": ch["group"],
            "logo": ch["logo"],
        }
        for code, country, url in IPTV_PLAYLISTS
        for ch in _playlist_channels(code, country, url)
        if ch["url"] not in _dead_channels
    ]
    return {
        "streams": [
            {
                "id": "slotcast",
                "name": "Slotcast live",
                "url": "/api/live/playlist.m3u8",
                "kind": "live",
                "note": REEL.message,
            },
            *(
                {
                    "id": ch["id"],
                    "name": ch["name"],
                    "url": f"/api/tv?u={urllib.parse.quote(ch['url'], safe='')}",
                    "kind": "live",
                    "note": ch["note"],
                    "group": "Ad-heavy 24/7",
                }
                for ch in IPTV_CHANNELS
            ),
            *countries,
        ]
    }


def _tv_link(url: str) -> str:
    return f"/api/tv?u={urllib.parse.quote(url, safe='')}"


@app.get("/api/tv")
def tv_proxy(u: str):
    """Same-origin pass-through for IPTV: playlists, keys, init maps and segments.

    Plain def so the blocking fetch runs in the thread pool and never stalls /api/decide.
    """
    import re

    from fastapi.responses import Response

    if not u.startswith(("http://", "https://")):
        raise HTTPException(400, "Only http(s) sources")
    try:
        req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = resp.read()
            final = resp.geturl()
            content_type = resp.headers.get("Content-Type", "application/octet-stream")
    except urllib.error.HTTPError as exc:
        raise HTTPException(exc.code, f"Upstream {exc.reason}") from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(502, f"Proxy failed: {exc}") from exc

    if data.lstrip()[:7] == b"#EXTM3U":
        text = data.decode("utf-8", errors="replace")

        def absolute(ref: str) -> str:
            return _tv_link(urllib.parse.urljoin(final, ref))

        lines = []
        for line in text.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#"):
                lines.append(absolute(stripped))
            elif 'URI="' in stripped:
                lines.append(re.sub(r'URI="([^"]+)"', lambda m: f'URI="{absolute(m.group(1))}"', line))
            else:
                lines.append(line)
        return Response(
            content="\n".join(lines) + "\n",
            media_type="application/vnd.apple.mpegurl",
            headers={"Cache-Control": "no-cache"},
        )

    return Response(content=data, media_type=content_type, headers={"Cache-Control": "public, max-age=60"})


@app.get("/api/live/playlist.m3u8")
def live_playlist():
    from fastapi.responses import Response
    from reel import REEL

    if not REEL.playlist:
        raise HTTPException(503, REEL.message)
    return Response(
        content=REEL.playlist,
        media_type="application/vnd.apple.mpegurl",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/api/live/seg/{name}")
def live_segment(name: str):
    from fastapi.responses import FileResponse
    from reel import REEL

    path = REEL.segment_file(name)
    if path is None:
        raise HTTPException(404, "Segment not in the live window")
    return FileResponse(
        path,
        media_type="video/mp2t",
        headers={"Cache-Control": "public, max-age=3600"},
    )


_STREAM_ORIGINS = {
    "tears": "https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/",
    "mux": "https://test-streams.mux.dev/x36xhzz/",
    "bipbop": "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/",
}


@app.get("/api/hls/{channel}/{path:path}")
async def hls_proxy(channel: str, path: str):
    """Proxy HLS so the video element is same-origin and canvas capture works."""
    from fastapi.responses import Response

    base = _STREAM_ORIGINS.get(channel)
    if not base:
        raise HTTPException(404, "Unknown channel")

    # Master playlist aliases
    if path == "master.m3u8":
        if channel == "tears":
            target = base + ".m3u8"
        elif channel == "mux":
            target = base + "x36xhzz.m3u8"
        else:
            target = base + "master.m3u8"
    else:
        target = urllib.parse.urljoin(base, path)

    try:
        req = urllib.request.Request(
            target,
            headers={"User-Agent": "SlotcastDemo/0.1"},
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = resp.read()
            content_type = resp.headers.get("Content-Type", "application/octet-stream")
    except urllib.error.HTTPError as exc:
        raise HTTPException(exc.code, f"Upstream {exc.reason}") from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(502, f"Proxy failed: {exc}") from exc

    # Rewrite playlist URIs to stay on our proxy (relative to this playlist's folder)
    if path.endswith(".m3u8") or "mpegurl" in content_type or data[:1] == b"#":
        text = data.decode("utf-8", errors="replace")
        playlist_dir = path.rsplit("/", 1)[0] if "/" in path else ""
        lines = []
        for line in text.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#"):
                if stripped.startswith("http"):
                    lines.append(
                        f"/api/hls-abs?u={urllib.parse.quote(stripped, safe='')}"
                    )
                else:
                    rel = (
                        f"{playlist_dir}/{stripped}" if playlist_dir else stripped
                    )
                    lines.append(f"/api/hls/{channel}/{rel}")
            else:
                lines.append(line)
        data = ("\n".join(lines) + "\n").encode("utf-8")
        content_type = "application/vnd.apple.mpegurl"

    return Response(
        content=data,
        media_type=content_type,
        headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "no-cache"},
    )


@app.get("/api/hls-abs")
async def hls_abs(u: str):
    from fastapi.responses import Response

    try:
        req = urllib.request.Request(u, headers={"User-Agent": "SlotcastDemo/0.1"})
        with urllib.request.urlopen(req, timeout=20) as resp:
            data = resp.read()
            content_type = resp.headers.get("Content-Type", "application/octet-stream")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(502, f"Proxy failed: {exc}") from exc

    # Nested playlists with absolute children
    if "mpegurl" in content_type or (data[:1] == b"#" and b".m3u8" in data):
        text = data.decode("utf-8", errors="replace")
        base = u.rsplit("/", 1)[0] + "/"
        lines = []
        for line in text.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#"):
                abs_url = stripped if stripped.startswith("http") else urllib.parse.urljoin(base, stripped)
                lines.append(f"/api/hls-abs?u={urllib.parse.quote(abs_url, safe='')}")
            else:
                lines.append(line)
        data = ("\n".join(lines) + "\n").encode("utf-8")
        content_type = "application/vnd.apple.mpegurl"

    return Response(
        content=data,
        media_type=content_type,
        headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "no-cache"},
    )
