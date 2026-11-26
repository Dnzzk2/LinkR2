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
| Vault (scrypt + AES-GCM, cookie session) | **not ported** — next |
| Connections / presign / object listing | not ported |
| Usage analytics | not ported |

Until the vault is ported the desktop window boots and fails its first
`/api/vault/status` call; the browser build keeps using the Node sidecar.
