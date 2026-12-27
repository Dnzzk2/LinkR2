#!/usr/bin/env bash
# Desktop development with HMR: the window loads the Vite dev server (5174) and
# its /api calls are proxied to the Rust API (8788) that the desktop binary
# starts. Frontend edits hot-reload; only Rust edits need a restart.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=5174
node node_modules/vite/bin/vite.js --host 127.0.0.1 --port "$PORT" --strictPort &
VITE_PID=$!
trap 'kill "$VITE_PID" 2>/dev/null || true' EXIT

owns_dev_port() {
  kill -0 "$VITE_PID" 2>/dev/null &&
    lsof -nP -a -p "$VITE_PID" -iTCP@"127.0.0.1:$PORT" -sTCP:LISTEN >/dev/null
}

for _ in $(seq 1 120); do
  if ! kill -0 "$VITE_PID" 2>/dev/null; then break; fi
  if owns_dev_port && curl -sf -o /dev/null "http://127.0.0.1:$PORT/"; then break; fi
  sleep 0.25
done

if ! owns_dev_port; then
  echo "LinkR2 could not start its own Vite listener on 127.0.0.1:$PORT." >&2
  exit 1
fi

cd src-tauri
cargo build --bin r2-lab-desktop
owns_dev_port || exit 1
R2LAB_URL="http://127.0.0.1:$PORT/" "${CARGO_TARGET_DIR:-target}/debug/r2-lab-desktop"
