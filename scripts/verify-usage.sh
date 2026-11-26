#!/usr/bin/env bash
# Compare the Node sidecar's usage/metrics numbers with the Rust API's, using
# the real vault. The master password is only read locally; nothing is sent
# anywhere except your own two local servers.
set -euo pipefail
cd "$(dirname "$0")/.."

NODE=http://127.0.0.1:8787
RUST=http://127.0.0.1:8788
OUT=/tmp/r2-verify
mkdir -p "$OUT"

read -r -s -p "master password: " PW; echo
if [ -z "$PW" ]; then echo "empty password" >&2; exit 1; fi

echo "== node =="
curl -sf -c "$OUT/node.cookie" -X POST "$NODE/api/vault/unlock" \
  -H 'Content-Type: application/json' -d "{\"password\":\"$PW\"}" >/dev/null
CID=$(curl -sf -b "$OUT/node.cookie" "$NODE/api/connections" | python3 -c \
  "import json,sys; d=json.load(sys.stdin); print(next(c['id'] for c in d['connections'] if c.get('hasAnalyticsToken')))")
echo "connection: $CID"
curl -sf -b "$OUT/node.cookie" "$NODE/api/connections/$CID/usage?refresh=1" > "$OUT/node-usage.json"
curl -sf -b "$OUT/node.cookie" "$NODE/api/connections/$CID/metrics?range=30d&refresh=1" > "$OUT/node-metrics.json"
curl -sf -b "$OUT/node.cookie" "$NODE/api/overview?refresh=1" > "$OUT/node-overview.json"

echo "== rust =="
# Always start from a clean Rust server so no stale cache can mask a diff.
pkill -f "target/debug/r2lab-api" 2>/dev/null || true
sleep 0.5
( cd src-tauri && cargo build --bin r2lab-api >"$OUT/rust-build.log" 2>&1 )
( cd src-tauri && VAULT_PATH="../.data/vault.json" SESSION_SECRET=verify \
    nohup ./target/debug/r2lab-api >"$OUT/rust.log" 2>&1 & )
for _ in $(seq 1 60); do curl -sf -o /dev/null "$RUST/api/health" && break; sleep 0.5; done
curl -sf -c "$OUT/rust.cookie" -X POST "$RUST/api/vault/unlock" \
  -H 'Content-Type: application/json' -d "{\"password\":\"$PW\"}" >/dev/null
curl -sf -b "$OUT/rust.cookie" "$RUST/api/connections/$CID/usage?refresh=1" > "$OUT/rust-usage.json"
curl -sf -b "$OUT/rust.cookie" "$RUST/api/connections/$CID/metrics?range=30d&refresh=1" > "$OUT/rust-metrics.json"
curl -sf -b "$OUT/rust.cookie" "$RUST/api/overview?refresh=1" > "$OUT/rust-overview.json"
pkill -f "target/debug/r2lab-api" 2>/dev/null || true

python3 - "$OUT" <<'PY'
import json, sys
out = sys.argv[1]

def load(name):
    try:
        return json.load(open(f"{out}/{name}"))
    except Exception as error:
        return {"__error": str(error)}

usage = {"node": load("node-usage.json"), "rust": load("rust-usage.json")}
metrics = {"node": load("node-metrics.json"), "rust": load("rust-metrics.json")}
overview = {"node": load("node-overview.json"), "rust": load("rust-overview.json")}

def row(label, a, b):
    same = "OK " if a == b else "DIFF"
    print(f"{same} {label:<18} node={a!s:<14} rust={b!s}")

def row_count(label, a, b, tolerance=5):
    # Live requests (the browser polls) keep arriving between the two calls,
    # so a small delta is expected; anything larger is a real difference.
    if a == b:
        print(f"OK  {label:<18} node={a!s:<14} rust={b!s}")
    elif isinstance(a, (int, float)) and isinstance(b, (int, float)) and abs(a - b) <= tolerance:
        print(f"OK~ {label:<18} node={a!s:<14} rust={b!s} (live delta {b - a:+})")
    else:
        print(f"DIFF {label:<18} node={a!s:<14} rust={b!s}")

def num(value):
    return round(value, 2) if isinstance(value, (int, float)) else value

print("\n== usage ==")
for key in ("storageBytes", "objectCount", "classA", "classB", "totalOps", "bucketCount"):
    try:
        if key in ("classA", "classB", "totalOps"):
            row_count(key, num(usage["node"]["usage"].get(key)), num(usage["rust"]["usage"].get(key)))
        else:
            row(key, num(usage["node"]["usage"].get(key)), num(usage["rust"]["usage"].get(key)))
    except Exception:
        print("usage payloads unavailable:", usage)
        break

print("\n== metrics ==")
try:
    n, r = metrics["node"]["metrics"], metrics["rust"]["metrics"]
    for key in ("storageCurrent", "storageAverage", "objectCount", "classA", "classB",
                "bytesUpload", "bytesDownload"):
        if key in ("classA", "classB"):
            row_count(key, num(n.get(key)), num(r.get(key)))
        else:
            row(key, num(n.get(key)), num(r.get(key)))
    row("points", len(n.get("points") or []), len(r.get("points") or []))
    row("actions", len(n.get("actions") or []), len(r.get("actions") or []))
    row("buckets", len(n.get("buckets") or []), len(r.get("buckets") or []))
    np = n.get("points") or []
    rp = r.get("points") or []
    if np and rp:
        row("first.t", np[0].get("t"), rp[0].get("t"))
        row("last.t", np[-1].get("t"), rp[-1].get("t"))
        row("last.storage", num(np[-1].get("storageBytes")), num(rp[-1].get("storageBytes")))
except Exception:
    print("metrics payloads unavailable:", metrics)

print("\n== overview ==")
n, r = overview["node"], overview["rust"]
if "__error" in n or "__error" in r:
    print("overview payloads unavailable:", n.get("__error"), r.get("__error"))
else:
    row("connections", len(n.get("connections") or []), len(r.get("connections") or []))
    row("buckets", len(n.get("buckets") or []), len(r.get("buckets") or []))
    for key in ("connections", "buckets", "objects", "storageBytes",
                "accountsWithAnalytics", "accountsTotal"):
        row("totals." + key, num((n.get("totals") or {}).get(key)),
            num((r.get("totals") or {}).get(key)))
    row("activity", len(n.get("activity") or []), len(r.get("activity") or []))
    row("actions", len(n.get("actions") or []), len(r.get("actions") or []))
    row("storage series", len(n.get("storage") or []), len(r.get("storage") or []))
    row("objects series", len(n.get("objects") or []), len(r.get("objects") or []))
    row("partial", n.get("partial"), r.get("partial"))
PY
echo
echo "raw fixtures: $OUT"
