#!/usr/bin/env bash
# Desktop development with HMR: the window loads the Vite dev server (5174) and
# its /api calls are proxied to the Rust API (8788) that the desktop binary
# starts. Frontend edits hot-reload; only Rust edits need a restart.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=5174
VITE_API_TARGET=http://127.0.0.1:8788 npx vite --port "$PORT" --strictPort &
VITE_PID=$!
trap 'kill "$VITE_PID" 2>/dev/null || true' EXIT

for _ in $(seq 1 120); do
  if curl -sf -o /dev/null "http://127.0.0.1:$PORT/"; then break; fi
  sleep 0.25
done

cd src-tauri
R2LAB_URL="http://127.0.0.1:$PORT/" cargo run --bin r2-lab-desktop
