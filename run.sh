#!/usr/bin/env bash
# One command for the Slotcast demo: deps if needed, then API + studio.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"

API_PORT="${API_PORT:-8787}"
WEB_PORT="${WEB_PORT:-5173}"
PY="${ROOT}/backend/.venv/bin/python"
PIP="${ROOT}/backend/.venv/bin/pip"
UVICORN="${ROOT}/backend/.venv/bin/uvicorn"

if [[ ! -d frontend/node_modules ]]; then
  echo "→ installing frontend packages"
  npm --prefix frontend install
fi

if [[ ! -x "$UVICORN" ]]; then
  echo "→ creating Python environment"
  python3 -m venv backend/.venv
  "$PIP" install -U pip
  "$PIP" install -r backend/requirements.txt
fi

if ! command -v ffmpeg >/dev/null 2>&1 && [[ ! -x /opt/homebrew/bin/ffmpeg && ! -x /usr/local/bin/ffmpeg ]]; then
  echo "→ ffmpeg is required for the local live reel"
  echo "  Install it with: brew install ffmpeg"
fi

if ! "$PY" -c "import torch" >/dev/null 2>&1; then
  echo "→ installing CPU PyTorch"
  "$PIP" install torch --index-url https://download.pytorch.org/whl/cpu
fi

cleanup() {
  local pid
  for pid in "${PIDS[@]:-}"; do
    kill "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
PIDS=()
trap cleanup EXIT INT TERM

echo "→ API   http://127.0.0.1:${API_PORT}"
echo "→ Studio http://127.0.0.1:${WEB_PORT}"
echo "  Ctrl+C stops both."

"$UVICORN" main:app --app-dir backend --host 127.0.0.1 --port "$API_PORT" &
PIDS+=("$!")

npm --prefix frontend run dev -- --host 127.0.0.1 --port "$WEB_PORT" --strictPort &
PIDS+=("$!")

wait
