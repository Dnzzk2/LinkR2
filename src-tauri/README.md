# R2 Lab desktop shell (Tauri 2 + Rust)

The desktop build keeps the React UI and replaces the Node sidecar with a Rust
API. To keep the session cookie same-origin, the window loads the local API
(`http://127.0.0.1:8788/`), which also serves the built frontend from `../dist`.

```
npm run build          # writes dist/
npm run desktop        # cargo run --bin r2-lab-desktop
npm run desktop:api    # API only, no window (useful for curl)
```

`R2LAB_DIST` overrides the frontend directory (defaults to `../dist` relative to
`src-tauri`).

## Migration status

| Piece | Status |
|---|---|
| Tauri shell (window, icon, bundle config) | scaffolded, launches |
| Rust API skeleton (`GET /api/health`) | done |
| Static frontend serving | done |
| Vault crypto + `status` / `setup` / `unlock` / `lock` | done, byte-compatible |
| Session cookie (HMAC-SHA256, SameSite=Strict) | done |
| SigV4 presigner + presign-upload / presign-download | done, signatures verified |
| ListBuckets + ListObjectsV2 (signed GET, XML) | done, XML unit-tested |
| Session gate on protected routes | done |
| Multipart upload (create / part-url / complete / abort / parts) | done |
| Delete object | done |
| Preferences (quota policy) GET/PATCH | done |
| Connections CRUD + test connection | done |
| Activity log (JSONL, filters, 200 cap) | done |
| Single copy/move + create folder | done |
| Batch copy/move | done |
| Global search (recursive ListObjectsV2 + filters) | done |
| Usage totals (Cloudflare GraphQL, 5 min cache) | done |
| Object metadata (HEAD) | done |
| Usage metrics (3 GraphQL datasets, hourly points) | done |
| Overview aggregation (buckets + 30d metrics) | done |
| Batch delete | done |
| Bucket create/delete, auth status, logout, config | done |
| Local ledger fallback / archive (zip stream) | not ported |
| Usage analytics | not ported |

The Rust vault reads the same file as the Node sidecar: same scrypt parameters
(N=32768, r=8, p=1), same AES-256-GCM sealing and the same AAD labels
(`verifier`, `conn:<id>:access`, `conn:<id>:secret`, `conn:<id>:analytics`).

The desktop build can unlock, manage connections and preferences, list buckets
and objects, search, download, upload (single PUT and multipart), delete,
copy/move (single and batch) and create folders.
Connections without an Analytics Token (and the metrics time series) still
answer `501 NOT_PORTED` so the client fails cleanly instead of parsing HTML.
The browser build still uses the Node sidecar.

## Running the desktop app

```bash
npm run desktop   # builds dist, then cargo run --bin r2-lab-desktop
```

The window loads `http://127.0.0.1:8788/`, which the Rust process serves from
`dist`, so the UI and the API share an origin and the session cookie works.

Vault resolution, in order: `VAULT_PATH`, the repo's `.data/vault.json`
(both `.data` and `../.data` are checked, so the web sidecar and the desktop
app share one vault during development), then
`~/Library/Application Support/r2-lab-desktop/vault.json` for a packaged app.

`dist` resolution: `R2LAB_DIST`, then next to the executable
(`Contents/Resources/dist` in a macOS bundle), then `../dist`.
