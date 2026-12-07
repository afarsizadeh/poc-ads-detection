"""Build a local live HLS reel from the demo films, with a fresh ad break every loop.

Every 30 seconds of the reel contains at least 5 seconds of advertisement.
Ad placement is chosen again each time the programme loops.
"""

from __future__ import annotations

import os
import random
import shutil
import subprocess
import threading
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parent / "media"
PROG_DIR = ROOT / "programme"
AD_DIR = ROOT / "ads"
LIVE_DIR = ROOT / "live"
FONT = ROOT / "font.ttf"

CLIP_SECONDS = 60
SEG_SECONDS = 2
BLOCK_SLOTS = 15  # 30 seconds at 2 seconds each
AD_SLOTS = (3, 4, 5)  # 6, 8, or 10 seconds — all at least 5
WINDOW_SECONDS = 60

PROGRAMMES = (
    (
        "tears",
        "https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/tears-of-steel-audio_eng=128002-video_eng=1001000.m3u8",
    ),
    (
        "bunny",
        "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
    ),
    (
        "bipbop",
        "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8",
    ),
)

ADS = (
    {
        "id": "harbor",
        "color": "0x3A2418",
        "beats": (
            (0, 3.2, "HARBOR ROAST", 68),
            (3.2, 6.4, "Whole bean. Late edits.", 36),
            (6.4, 10, "Order a bag", 54),
        ),
    },
    {
        "id": "northline",
        "color": "0x1C3A4A",
        "beats": (
            (0, 3.2, "NORTHLINE TOOLS", 60),
            (3.2, 6.4, "Cut once. Measure never.", 36),
            (6.4, 10, "Shop the kit", 54),
        ),
    },
    {
        "id": "clearpath",
        "color": "0x14382C",
        "beats": (
            (0, 3.2, "CLEARPATH TRANSIT", 54),
            (3.2, 6.4, "One pass. Every line.", 36),
            (6.4, 10, "Get a pass", 54),
        ),
    },
)


@dataclass(frozen=True)
class Seg:
    path: Path
    dur: float
    kind: str
    source: str


@dataclass
class LivePiece:
    seq: int
    dur: float
    path: Path
    boundary: bool


def build_timeline(programme: list[Seg], ads: list[list[Seg]], rng: random.Random) -> list[Seg]:
    """Walk the programme once. Each block is 30 seconds, with one ad of 6–10 seconds."""
    out: list[Seg] = []
    index = 0
    while index < len(programme):
        ad_n = rng.choice(AD_SLOTS)
        prog_n = min(BLOCK_SLOTS - ad_n, len(programme) - index)
        total = prog_n + ad_n
        ad_at = rng.randint(0, total - ad_n)
        spot = rng.choice(ads)
        if len(spot) <= ad_n:
            chosen = [spot[i % len(spot)] for i in range(ad_n)]
        else:
            start = rng.randint(0, len(spot) - ad_n)
            chosen = spot[start : start + ad_n]
        for slot in range(total):
            if ad_at <= slot < ad_at + ad_n:
                out.append(chosen[slot - ad_at])
            else:
                out.append(programme[index])
                index += 1
    return out


def _log(message: str) -> None:
    print(f"[reel] {message}", flush=True)


def _ffmpeg() -> str | None:
    found = shutil.which("ffmpeg")
    if found:
        return found
    for candidate in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"):
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    return None


def _ffprobe(ffmpeg: str) -> str:
    sibling = Path(ffmpeg).with_name("ffprobe")
    if sibling.is_file():
        return str(sibling)
    found = shutil.which("ffprobe")
    return found or str(sibling)


def _fetch(url: str) -> bytes:
    last: Exception | None = None
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "SlotcastDemo/0.1"})
            with urllib.request.urlopen(req, timeout=40) as resp:
                return resp.read()
        except Exception as exc:  # noqa: BLE001
            last = exc
            time.sleep(0.4 * (attempt + 1))
    raise RuntimeError(str(last) if last else "download failed")


def _media_playlist(url: str) -> tuple[str, str]:
    text = _fetch(url).decode("utf-8", errors="replace")
    if "#EXTINF" in text:
        return url, text
    variants: list[tuple[int, str]] = []
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    for index, line in enumerate(lines):
        if not line.startswith("#EXT-X-STREAM-INF") or "RESOLUTION=" not in line:
            continue
        uri = next((item for item in lines[index + 1 :] if not item.startswith("#")), "")
        if not uri:
            continue
        height = int(line.split("RESOLUTION=")[1].split(",")[0].split("x")[1])
        variants.append((height, urllib.parse.urljoin(url, uri)))
    if not variants:
        raise RuntimeError(f"no video variant in {url}")
    variants.sort(key=lambda item: abs(item[0] - 540))
    chosen = variants[0][1]
    return chosen, _fetch(chosen).decode("utf-8", errors="replace")


def _download_hls(url: str, dest: Path, seconds: float) -> None:
    media_url, text = _media_playlist(url)
    base = media_url.rsplit("/", 1)[0] + "/"
    chosen: list[str] = []
    pending: float | None = None
    total = 0.0
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("#EXTINF:"):
            pending = float(line.split(":", 1)[1].split(",")[0])
        elif line and not line.startswith("#") and pending is not None:
            chosen.append(urllib.parse.urljoin(base, line))
            total += pending
            pending = None
            if total >= seconds:
                break
    if not chosen:
        raise RuntimeError(f"no segments in {url}")
    parts = dest.parent / f"{dest.stem}-parts"
    if parts.exists():
        shutil.rmtree(parts)
    parts.mkdir(parents=True)
    paths: list[Path] = []
    try:
        for index, seg_url in enumerate(chosen):
            path = parts / f"{index:03d}.ts"
            path.write_bytes(_fetch(seg_url))
            paths.append(path)
        listing = parts / "list.txt"
        listing.write_text("".join(f"file '{path}'\n" for path in paths))
        ffmpeg = _ffmpeg()
        if not ffmpeg:
            raise RuntimeError("ffmpeg is not installed")
        _run(
            [
                ffmpeg,
                "-y",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(listing),
                "-c",
                "copy",
                str(dest),
            ]
        )
    finally:
        shutil.rmtree(parts, ignore_errors=True)


def _ffmpeg_env() -> dict[str, str]:
    env = os.environ.copy()
    for candidate in (
        "/opt/homebrew/etc/ca-certificates/cert.pem",
        "/etc/ssl/cert.pem",
    ):
        if os.path.isfile(candidate):
            env["SSL_CERT_FILE"] = candidate
            break
    return env


def _run(args: list[str]) -> None:
    proc = subprocess.run(args, capture_output=True, text=True, env=_ffmpeg_env())
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip().splitlines()
        detail = tail[-1] if tail else "ffmpeg failed"
        raise RuntimeError(detail)


def _duration(ffprobe: str, path: Path) -> float:
    proc = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nokey=1:noprint_wrappers=1",
            str(path),
        ],
        capture_output=True,
        text=True,
    )
    try:
        return float((proc.stdout or "0").strip() or 0)
    except ValueError:
        return 0.0


def _has_audio(ffprobe: str, path: Path) -> bool:
    proc = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "csv=p=0",
            str(path),
        ],
        capture_output=True,
        text=True,
    )
    return "audio" in (proc.stdout or "")


def _encode_args() -> list[str]:
    return [
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-profile:v",
        "main",
        "-level",
        "3.1",
        "-pix_fmt",
        "yuv420p",
        "-r",
        "24",
        "-g",
        "48",
        "-keyint_min",
        "48",
        "-sc_threshold",
        "0",
        "-b:v",
        "900k",
        "-maxrate",
        "1200k",
        "-bufsize",
        "1800k",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-b:a",
        "96k",
    ]


def _segment(ffmpeg: str, ffprobe: str, mp4: Path, folder: Path, prefix: str, kind: str, source: str) -> list[Seg]:
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob(f"{prefix}_*.ts"):
        old.unlink()
    pattern = str(folder / f"{prefix}_%03d.ts")
    _run(
        [
            ffmpeg,
            "-y",
            "-i",
            str(mp4),
            "-c",
            "copy",
            "-f",
            "segment",
            "-segment_time",
            str(SEG_SECONDS),
            "-break_non_keyframes",
            "0",
            "-reset_timestamps",
            "0",
            pattern,
        ]
    )
    segs: list[Seg] = []
    for path in sorted(folder.glob(f"{prefix}_*.ts")):
        dur = _duration(ffprobe, path)
        if dur < 1.2:
            path.unlink()
            continue
        segs.append(Seg(path, dur, kind, source))
    return segs


def _rgb(color: str) -> tuple[int, int, int]:
    hex_color = color[2:] if color.startswith("0x") else color
    return tuple(int(hex_color[i : i + 2], 16) for i in (0, 2, 4))  # type: ignore[return-value]


def _make_card(ffmpeg: str, dest: Path, color: str, beats: tuple, seconds: float) -> None:
    """Draw the commercial with Pillow. This ffmpeg build has no drawtext filter."""
    from PIL import Image, ImageDraw, ImageFont

    width, height, fps = 960, 540, 24
    frames = int(seconds * fps)
    background = _rgb(color)
    fonts = {
        size: ImageFont.truetype(str(FONT), size)
        for size in {22, *(size for _a, _b, _text, size in beats)}
    }
    proc = subprocess.Popen(
        [
            ffmpeg,
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            f"{width}x{height}",
            "-r",
            str(fps),
            "-i",
            "-",
            "-f",
            "lavfi",
            "-t",
            str(seconds),
            "-i",
            "anullsrc=channel_layout=stereo:sample_rate=48000",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            *_encode_args(),
            "-shortest",
            str(dest),
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        env=_ffmpeg_env(),
    )
    assert proc.stdin is not None
    try:
        for frame in range(frames):
            t = frame / fps
            image = Image.new("RGB", (width, height), background)
            draw = ImageDraw.Draw(image)
            draw.rectangle((0, height - 72, width, height), fill=(255, 248, 236))
            label = "ADVERTISEMENT"
            label_font = fonts[22]
            box = draw.textbbox((0, 0), label, font=label_font)
            draw.text(
                ((width - (box[2] - box[0])) / 2, height - 48),
                label,
                font=label_font,
                fill=background,
            )
            for start, end, text, size in beats:
                if start <= t < end:
                    face = fonts[size]
                    box = draw.textbbox((0, 0), text, font=face)
                    draw.text(
                        ((width - (box[2] - box[0])) / 2, (height - (box[3] - box[1])) / 2 - 24),
                        text,
                        font=face,
                        fill=(255, 248, 236),
                    )
            proc.stdin.write(image.tobytes())
    finally:
        proc.stdin.close()
    err = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
    if proc.wait() != 0:
        tail = err.strip().splitlines()
        raise RuntimeError(tail[-1] if tail else "card encode failed")


class Reel:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.playlist = ""
        self.message = "Preparing the live reel…"
        self._prog: list[Seg] = []
        self._ads: list[list[Seg]] = []
        self._slate: list[Seg] = []
        self._started = False

    def start(self) -> None:
        with self._lock:
            if self._started:
                return
            self._started = True
        threading.Thread(target=self._prepare, name="reel-prepare", daemon=True).start()

    def segment_file(self, name: str) -> Path | None:
        if not name.startswith("s") or not name.endswith(".ts"):
            return None
        number = name[1:-3]
        if not number.isdigit():
            return None
        path = LIVE_DIR / name
        if path.is_file():
            return path
        return None

    def _set_message(self, message: str) -> None:
        with self._lock:
            self.message = message
        _log(message)

    def _prepare(self) -> None:
        ffmpeg = _ffmpeg()
        if not ffmpeg:
            self._set_message("ffmpeg is not installed")
            return
        ffprobe = _ffprobe(ffmpeg)
        try:
            ROOT.mkdir(parents=True, exist_ok=True)
            self._ensure_font()
            self._slate = self._build_slate(ffmpeg, ffprobe)
            self._ads = self._build_ads(ffmpeg, ffprobe)
        except Exception as exc:  # noqa: BLE001
            self._set_message(f"Could not build the reel: {exc}")
            return
        threading.Thread(target=self._emit, name="reel-live", daemon=True).start()
        self._download_all(ffmpeg, ffprobe)

    def _ensure_font(self) -> None:
        if FONT.is_file():
            return
        source = Path("/System/Library/Fonts/Supplemental/Arial Bold.ttf")
        if not source.is_file():
            source = Path("/System/Library/Fonts/Supplemental/Arial.ttf")
        shutil.copyfile(source, FONT)

    def _build_slate(self, ffmpeg: str, ffprobe: str) -> list[Seg]:
        dest = ROOT / "slate.mp4"
        if not dest.is_file():
            _make_card(
                ffmpeg,
                dest,
                "0x161C1A",
                ((0, 8, "SLOTCAST", 72),),
                8,
            )
        return _segment(ffmpeg, ffprobe, dest, ROOT / "slate", "slate", "slate", "slate")

    def _build_ads(self, ffmpeg: str, ffprobe: str) -> list[list[Seg]]:
        groups: list[list[Seg]] = []
        for spec in ADS:
            dest = AD_DIR / f"{spec['id']}.mp4"
            dest.parent.mkdir(parents=True, exist_ok=True)
            if not dest.is_file():
                self._set_message(f"Making the {spec['id']} commercial…")
                _make_card(ffmpeg, dest, spec["color"], spec["beats"], 10)
            segs = _segment(ffmpeg, ffprobe, dest, AD_DIR / spec["id"], spec["id"], "ad", spec["id"])
            if segs:
                groups.append(segs)
        if not groups:
            raise RuntimeError("no advertisement segments")
        return groups

    def _download_all(self, ffmpeg: str, ffprobe: str) -> None:
        for source, url in PROGRAMMES:
            try:
                segs = self._download_one(ffmpeg, ffprobe, source, url)
            except Exception as exc:  # noqa: BLE001
                _log(f"{source} skipped: {exc}")
                continue
            if not segs:
                continue
            with self._lock:
                self._prog.extend(segs)
            self._set_message("Live")

    def _download_one(self, ffmpeg: str, ffprobe: str, source: str, url: str) -> list[Seg]:
        dest = PROG_DIR / f"{source}.mp4"
        dest.parent.mkdir(parents=True, exist_ok=True)
        if not dest.is_file() or dest.stat().st_size < 100_000:
            self._set_message(f"Downloading {source}…")
            raw = dest.with_suffix(".src.ts")
            _download_hls(url, raw, CLIP_SECONDS)
            self._set_message(f"Preparing {source}…")
            self._normalize_file(ffmpeg, ffprobe, raw, dest)
            raw.unlink(missing_ok=True)
        return _segment(ffmpeg, ffprobe, dest, PROG_DIR / source, source, "programme", source)

    def _normalize_file(self, ffmpeg: str, ffprobe: str, raw: Path, dest: Path) -> None:
        video = (
            "scale=960:540:force_original_aspect_ratio=decrease,"
            "pad=960:540:(ow-iw)/2:(oh-ih)/2,fps=24,format=yuv420p"
        )
        cmd = [ffmpeg, "-y", "-i", str(raw)]
        if _has_audio(ffprobe, raw):
            cmd += ["-vf", video, "-map", "0:v:0", "-map", "0:a:0"]
        else:
            cmd += [
                "-f",
                "lavfi",
                "-i",
                "anullsrc=channel_layout=stereo:sample_rate=48000",
                "-vf",
                video,
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-shortest",
            ]
        cmd += [*_encode_args(), str(dest)]
        _run(cmd)

    def _snapshot(self) -> tuple[list[Seg], list[list[Seg]]]:
        with self._lock:
            return list(self._prog), list(self._ads)

    def _emit(self) -> None:
        if LIVE_DIR.exists():
            shutil.rmtree(LIVE_DIR)
        LIVE_DIR.mkdir(parents=True, exist_ok=True)
        seq = 0
        window: list[LivePiece] = []
        timeline: list[Seg] = []
        index = 0
        rng = random.Random()
        next_tick = time.monotonic()
        while True:
            programme, ads = self._snapshot()
            if programme and ads and index >= len(timeline):
                rng.seed(time.time_ns())
                timeline = build_timeline(programme, ads, rng)
                index = 0
                self._set_message("Live")
            if timeline and index < len(timeline):
                seg = timeline[index]
                index += 1
                boundary = index == 1 or timeline[index - 2].source != seg.source
            elif self._slate:
                seg = self._slate[seq % len(self._slate)]
                boundary = seq % len(self._slate) == 0
            else:
                time.sleep(0.5)
                continue

            dest = LIVE_DIR / f"s{seq}.ts"
            if dest.exists():
                dest.unlink()
            try:
                os.link(seg.path, dest)
            except OSError:
                shutil.copyfile(seg.path, dest)

            window.append(LivePiece(seq, seg.dur, dest, boundary))
            while sum(item.dur for item in window) > WINDOW_SECONDS and len(window) > 6:
                old = window.pop(0)
                old.path.unlink(missing_ok=True)

            target = max(3, int(max(item.dur for item in window) + 0.999))
            lines = [
                "#EXTM3U",
                "#EXT-X-VERSION:3",
                f"#EXT-X-TARGETDURATION:{target}",
                f"#EXT-X-MEDIA-SEQUENCE:{window[0].seq}",
                "#EXT-X-INDEPENDENT-SEGMENTS",
            ]
            for item in window:
                if item.boundary:
                    lines.append("#EXT-X-DISCONTINUITY")
                lines.append(f"#EXTINF:{item.dur:.3f},")
                lines.append(f"seg/s{item.seq}.ts")
            text = "\n".join(lines) + "\n"
            with self._lock:
                self.playlist = text

            seq += 1
            if seq > 3:
                next_tick += seg.dur
                delay = next_tick - time.monotonic()
                if delay > 0:
                    time.sleep(delay)
                else:
                    next_tick = time.monotonic()


REEL = Reel()


def start_reel() -> None:
    REEL.start()
