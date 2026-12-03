# LinkR2

A local-first console for Cloudflare R2. It is being turned from a learning lab
into a desktop product: one instance per user, credentials on the user's machine,
no cloud account of our own.

**[Download the latest macOS build »](https://github.com/Dnzzk2/LinkR2/releases/latest)**

![Console](docs/console.png)

![Overview](docs/overview.png)

![Usage and quotas](docs/usage.png)

![Vault unlock](docs/login.png)

## Status

- **Tauri v2 desktop app + embedded Rust API (`r2lab-api`)**: single pure-Rust backend architecture (zero Node sidecar) with macOS `.app` / `.dmg` packaging via `npm run desktop:package`.
- **Single-Token R2 onboarding**: paste a single Cloudflare Account or User API Token (`Workers R2 Storage: Edit` + `Account Analytics: Read`) and LinkR2 automatically verifies it and derives the R2 S3 credentials (`Access Key ID` + `SHA-256` `Secret Access Key`) on the backend. Manual S3 key pairs remain supported.
- **Encrypted local credentials + multi-connection**: scrypt-derived key, AES-256-GCM encrypted credentials, HMAC-SHA256 session cookie, macOS Touch ID unlock, manual lock, and encrypted JSON backup/restore.
- **Overview & Usage Center**: Linear-style Overview (KPI bar, interactive Buckets table, 30-day activity, storage & object trends, API requests, recent ops) and Usage & Monitoring Center (free-tier quota meters, 7d / 30d / 90d historical trends, automatic refresh on token updates, and manual / headroom-first upload routing).
- **Bucket & Object Ops**: Incomplete multipart upload scanner & one-click cleanup, visual Bucket Lifecycle Rules editor with presets, in-place HTTP Headers (`Cache-Control`, `Content-Type`, `Content-Disposition`, `Content-Encoding`) and custom `x-amz-meta-*` metadata editing, Public Access / Custom Domains, and CORS management.

Previews are rendered locally in the browser: Markdown is sanitized, PDF/HTML run in sandboxed iframes, and heavy renderers are loaded on demand.

![Rich preview](docs/preview.png)

Quota, quick upload, and security settings are configurable on the preferences page:

![Quota preferences](docs/preferences.png)

See [docs/PRODUCT.md](docs/PRODUCT.md) for the product spec, data model,
security model, quota design, preview matrix, and roadmap.

## Features

- **Single-Token setup & multi-connection**: create a connection with just an Account ID and one Cloudflare API Token (auto-deriving S3 keys via Cloudflare verify + SHA-256), or use manual R2 S3 keys; add, edit, test, delete, switch, and auto-refresh all views on credential updates
- **R2 bucket management**: list/create/delete buckets, assign local-only friendly bucket aliases, manage public access (`r2.dev` & custom domains), CORS policies, **Bucket Lifecycle Rules** (with 7d abort-multipart / 30d expiry / 30d IA presets), and **Incomplete Multipart Upload cleanup**
- **Upload**: files and folders with preserved paths; presigned PUT for small files;
  8 MiB multipart with 3-way concurrency, retry, resume after refresh, and
  cancel/abort; conflict handling for overwrite/skip/rename
- **File management**: Grid view (default) with live folder peeking previews and Finder-style rubber-band marquee selection, Table view with 3-state column sorting, drag-to-folder move in both Grid & Table, inline `F2` rename, multi-select, batch download as a streamed ZIP, batch delete, copy/move, create/delete folder, right-click context menus, and keyboard shortcuts
- **In-place HTTP headers & metadata editor**: edit `Content-Type`, `Cache-Control` (with 1-click CDN presets), `Content-Disposition`, `Content-Encoding`, and custom `x-amz-meta-*` pairs via S3 `CopyObject (REPLACE)` without re-uploading
- **Encrypted local thumbnail cache** scoped per vault with automatic LRU cleanup
  and bucket/prefix/object invalidation
- **Menu bar & global shortcut quick image host**: upload clipboard images or copied
  files (`Cmd+Shift+U`), optional EXIF stripping, resizing, and WebP/JPEG
  transcoding, customizable path templates, and automatic Markdown/URL/HTML link copy
- **Local encrypted credentials** with Touch ID unlock (macOS Login Keychain, gated on device biometric support), in-app
  password rotation, and integrity-checked encrypted JSON backup/restore
- **Global search**: prefix search and recursive whole-bucket scan with an explicit Class A
  cost warning, live page/object progress, and a stop button
- **Gallery Quick Look preview** (`Space` to open/close, `←`/`→` with background
  preloading) & inline text/code editing: Markdown, CSV/TSV, XLSX, JSON, code, DOCX, HTML, ZIP, PDF, image, video, audio
- **Usage & Monitoring Center**: account-grouped free-tier quota meters, **7d / 30d / 90d** historical storage & Class A/B trend charts, local bucket scan + operation ledger fallback, actionable connection error / missing-token banners, and headroom-first upload routing
- **Quota preferences**: observe / balanced / strict presets, per-action blocking
  (uploads, copies, downloads, lists), metric selection, warning/hard thresholds,
  and unknown-usage behavior
- **Two-layer listing cache** (client 30s + server 20s with mutation invalidation),
  in-memory preview cache, and server usage cache (5 min) to reduce repeated R2
  requests; manual refresh bypasses the listing caches
- **Chinese / English UI** with persisted locale and browser-language default, plus **Light / Dark / System** theme
- **Share links** with selectable expiry (15 minutes to 24 hours) and history
- **Local security**: HttpOnly session cookie, CSRF Origin allowlist, and unlock rate limiting
- **Local mode**: `npm run local` boots SeaweedFS and the app without a cloud account

## Development

Requirements: Node.js 20.19+ / 22.12+ and Rust (Cargo).

```bash
npm install
cp .env.example .env
```

`.env` is **optional**. It is loaded at startup (real environment variables win)
and seeds the first connection when you create the vault. You can also leave it
empty and add connections in the UI.

```dotenv
R2_ACCOUNT_ID=           # 32 hex characters, not an API token
R2_ACCESS_KEY_ID=
R2_SECRET_ACCESS_KEY=
R2_BUCKET=
R2_REGION=auto
```

Then:

```bash
npm run dev
```

Open <http://127.0.0.1:5173>. The Rust API runs on `127.0.0.1:8788`; Vite proxies
`/api` to it. To run the full desktop shell with hot reload instead, use:

```bash
npm run desktop:dev
```

To build the macOS `.app` and `.dmg` bundles (output stays under
`src-tauri/target/release/bundle/`):

```bash
npm run desktop:package
```

To run Rust and frontend unit tests:

```bash
npm test
```

First run:

1. Set a master password. It is a local vault password, not an account.
2. If `.env` has R2 credentials, the first connection is seeded from it.
   Otherwise add a connection in the sidebar. The form accepts a 32-character
   Account ID or a full S3 endpoint.
3. The vault lives at `.data/vault.json` (mode `0600`) in dev or inside the app
   data directory when packaged. Back it up; there is no password recovery.

Optional backend settings, all read from the environment (see
[`.env.example`](.env.example) for the full list and defaults):

```dotenv
SESSION_SECRET=<openssl rand -hex 32>   # recommended; stable sessions
# VAULT_PATH=/path/to/vault.json        # default .data/vault.json in dev
# COOKIE_SECURE=1                       # when served over HTTPS
```

The local API is fixed to `127.0.0.1:8788` (falling back to 8789-8795 when the
port is taken); it is not configurable because the Host/Origin guard only accepts
loopback origins.

### No cloud account

```bash
npm run local
```

First run downloads SeaweedFS (~44 MB) to `.local-s3`, creates the `r2-lab`
bucket, and starts the Rust API + Vite with local credentials. Data stays in
`.local-s3/data`.

### R2 CORS

Browser uploads need a bucket CORS policy. The policy must allow the app origin
and expose `ETag` (required for multipart completion):

```json
[
  {
    "AllowedOrigins": [
      "http://127.0.0.1:5173",
      "http://localhost:5173",
      "http://127.0.0.1:8788",
      "http://localhost:8788",
      "tauri://localhost"
    ],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

## Architecture

```text
Browser/Desktop UI ── /api ──> Rust API sidecar (r2lab-api) ── S3 API ──> R2
       │                             (credentials + vault)
       └── presigned PUT/GET ───────────────────────────────────────────> R2
```

The Rust backend holds the vault key and credentials, signs requests (binding
`Content-Length` on upload URLs), encrypts cached image thumbnails inside the
vault scope, and enforces local quota checks; file bytes go directly between
the UI and R2.

Current folders:

```text
src-tauri/         Tauri v2 desktop app & sole Rust backend (r2lab-api)
  src/
    api.rs         Axum HTTP router, loopback/Origin/CSRF guards, S3 endpoints
    vault.rs       scrypt + AES-256-GCM vault, connections, local bucket aliases
    session.rs     HMAC-SHA256 session cookies (constant-time verify)
    s3.rs, sigv4.rs S3 REST client and AWS Signature V4 presigning
    usage.rs, ledger.rs, metrics.rs, cloudflare.rs  quotas, op ledger, analytics
    thumbnails.rs  encrypted on-disk thumbnail cache
    archive.rs     streamed ZIP archive downloads
    quick_upload.rs  clipboard quick image host (EXIF strip, resize, WebP/JPEG)
    desktop_native.rs + macos_native.m  Touch ID, Keychain, NSPasteboard, hotkey
src/               React UI
  App.tsx          composition root: wires the hooks and lays out the shell
  hooks/           feature state
    useListing       bucket/prefix browser, listing cache, pagination
    useConnections   connections, health, bucket discovery, repair
    useVaultSession  boot, unlock, lock, onboarding
    useUploads       upload queue, multipart, conflicts, drag and drop
    useFileActions   delete, move, copy, folder operations
    useGlobalSearch  prefix search and cancellable whole-bucket scan
    useUsage         analytics, quotas, upload routing
    useDownloads     presigned download, streamed ZIP
    useArchive       pack progress
    useTheme, useSelection, useDocumentTitle
  components/      screens and dialogs (sidebar, header, file browser,
                   grid Finder marquee selection, fix dialog, previews)
  components/ui/   shadcn components
  lib/             API client, uploads, listing cache, formatting, pure helpers
    __tests__/     TypeScript unit tests (`tsx --test`)
scripts/           local SeaweedFS helper, macOS packaging, SigV4 checks
docs/              product spec and screenshots
public/fonts/      KingHwaOldSong.woff2
```

## Security notes

- Bind to `127.0.0.1`; the Rust API rejects non-loopback `Host` headers and
  cross-origin/cross-site mutating requests.
- The vault is encrypted with scrypt (`N=32768, r=8, p=1`) and AES-256-GCM;
  the key lives in backend memory only and is wiped on lock.
- `.env`, `.data`, and the vault file are gitignored. Back up the vault; a lost
  master password cannot be recovered.
- Presigned URLs are bearer tokens with short expiries; upload presigns bind
  `Content-Length` and enforce quotas before signing.
- Quota enforcement follows the user's quota preferences. The balanced default
  blocks uploads/copies, leaves downloads/lists available, and never blocks
  deletes. Strict mode can also block downloads/lists. Quotas are shared by
  Cloudflare account; operations are tracked in a local ledger. Other S3 clients
  still bypass this. Cloudflare exposes budget alerts, not a hard R2 spend cap.

## Roadmap

1. ~~shadcn neutral shell; remove old CSS/lab UI~~ (done).
2. ~~Vault unlock, connections, onboarding~~ (done), including edit/test/delete and local bucket aliases.
3. ~~Cloudflare Analytics usage sync + local quota enforcement~~ (v0 done),
   including account-grouped usage, shared quotas, local operation ledger, and
   headroom-first routing.
4. ~~Rich previews (Markdown, XLSX, CSV, JSON, code, DOCX, HTML, ZIP) + Grid Finder marquee selection + encrypted thumbnail cache~~ (done).
5. ~~Tauri desktop packaging~~ (done): macOS `.app` / `.dmg` via `npm run desktop:package`.
6. Hosted user system (later).
7. Obsidian plugin (later).

## Font

KingHwaOldSong (京華老宋体) is self-hosted at
`public/fonts/KingHwaOldSong.woff2`. Check the font licence before public
distribution, especially commercial use.

## License

MIT
