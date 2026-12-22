# LinkR2

A local-first desktop console for **Cloudflare R2** — built with Tauri v2, React, and a single embedded Rust backend (`r2lab-api`). Your credentials stay encrypted on your machine, file transfers go directly between your device and R2, and there is no cloud account or relay server.

**[Download the latest macOS build »](https://github.com/Dnzzk2/LinkR2/releases/latest)**

> **Install on macOS:** Open the release DMG and drag **LinkR2.app** to **Applications**. Builds are ad-hoc signed and not notarized, so Gatekeeper blocks the first launch with an **Apple 无法验证** / **Apple cannot verify** warning. On current macOS, click **Done / 完成**, then go to **System Settings → Privacy & Security → Open Anyway**, authenticate, and open LinkR2 again. On older macOS you can also right-click LinkR2 → **Open**. If the app still reports as damaged or blocked, clear the quarantine flag with `xattr -dr com.apple.quarantine /Applications/LinkR2.app`. Requires macOS 12+ on Apple Silicon.

---

## Interface

### 1. Local Vault & Touch ID Unlock
Master password protected local vault (`scrypt` + `AES-256-GCM`) with native macOS **Touch ID** unlock. Credentials never leave your device.

![Vault unlock](docs/login.png)

### 2. Overview
At-a-glance summary of all configured R2 connections, buckets, tracked objects, storage footprint, and 30-day Class A / Class B activity trends.

![Overview](docs/overview.png)

### 3. Usage & Monitoring
Account-level free-tier quota meters (Storage, Class A writes, Class B reads), **7d / 30d / 90d** historical capacity and request charts, plus manual upload targeting with account-level quota guardrails.

![Usage and monitoring](docs/usage.png)

### 4. Bucket & File Browser
Finder-style Grid view with live folder peeking previews and rubber-band marquee selection, 3-state sortable Table view, drag-to-folder move, Quick Look gallery previews (with smooth zoom & pan), inline code/text editing, and live bucket usage strip.

![Bucket file browser](docs/files.png)

### 5. Preferences
Configure appearance (Light / Dark / System), Chinese / English UI, default bucket view, global-shortcut Quick Upload image host, quota guardrails, encrypted thumbnail cache, and vault backup/restore.

![Preferences](docs/preferences.png)

---

## Key Features

- **Single-Token Onboarding & Multi-Connection**: Connect with just your Account ID and a single Cloudflare API Token (`Workers R2 Storage: Edit` + `Account Analytics: Read`) — LinkR2 verifies it and derives S3 credentials automatically. Manual S3 key pairs are also supported.
- **R2 Bucket Operations**: Create/delete buckets, assign local-only friendly aliases, configure Public Access (`r2.dev` & custom domains) and CORS policies, manage **Bucket Lifecycle Rules** (with one-click presets), and clean up **Incomplete Multipart Uploads**.
- **Fast Direct Uploads & File Management**: Presigned PUT for small files and 8 MiB 3-way concurrent multipart uploads with retry, resume, and conflict resolution (`overwrite` / `skip` / `rename`). Supports folder uploads, inline `F2` rename, batch streamed ZIP downloads, and in-place HTTP Headers (`Cache-Control`, `Content-Type`, `Content-Disposition`, `Content-Encoding`) & `x-amz-meta-*` metadata editing.
- **Rich Local Previews & Inline Editing**: Quick Look gallery (`Space` to toggle, `←` / `→` with background preloading) for images (with multi-step zoom, Ctrl/⌘+wheel zoom, and drag-to-pan), video, audio, PDF, Markdown, CSV/TSV, XLSX, JSON, syntax-highlighted code, DOCX, HTML, and ZIP — plus inline editing and saving for text/code files.
- **Global Shortcut Quick Image Host**: Upload clipboard images or copied files (`Cmd+Shift+U`) with optional EXIF stripping, resizing, WebP/JPEG transcoding, custom path templates, and automatic Markdown/URL/HTML link copy.
- **Chrome Image Capture**: Hover a web page image and click once to upload it to the saved Quick Upload destination, or use the image context menu. The compact popup shows the destination and recent captures. See [extension/README.md](extension/README.md).
- **Encrypted Local Vault & Thumbnail Cache**: `scrypt` (`N=32768, r=8, p=1`) + `AES-256-GCM` vault with Touch ID unlock, password rotation, integrity-checked JSON backup/restore, and vault-scoped encrypted 256px thumbnail caching with automatic LRU eviction.
- **Quota Guardrails & Analytics**: Free-tier tracking via Cloudflare Analytics with local bucket scan + operation ledger fallback, observe / balanced / strict quota presets, and manual upload targeting that never switches accounts automatically.
- **Global Search**: Prefix search and cancellable recursive whole-bucket scan with explicit Class A cost awareness.
- **Always-current workspace**: Changes appear without manual refreshes; deleting a bucket updates every connection to the same account; returning to the app re-checks cloud state and stale snapshots.

See [docs/PRODUCT.md](docs/PRODUCT.md) for the full product spec, data model, security model, and preview matrix.

## Data freshness

LinkR2 keeps the console and the cloud in step without making every view fetch everything:

- Every successful write invalidates the snapshots that depend on it. Uploads, deletes, copies, moves, metadata edits, and quick uploads clear the overview; bucket or connection changes and vault session changes clear the overview, metrics, and usage snapshots.
- Bucket deletion is account-scoped. All connections to the same Cloudflare account drop the bucket from their lists, and stale aliases, public URLs, and a quick-upload target pointing at that bucket are removed.
- External changes are checked when the window regains focus (throttled) and whenever the workspace is re-entered or reloaded. Bucket lists are re-listed from R2 and stale snapshots are cleared before the UI reads them.
- Usage invalidation never clears in-flight upload reservations. Cloudflare Analytics can still lag behind R2; the **Refresh** and **Sync all** controls force a fresh Analytics read when you need one immediately.

---

## Development

Requirements: **Node.js 20.19+ / 22.12+** and **Rust (Cargo)**.

```bash
npm install
cp .env.example .env   # optional: seed initial connection on first launch
```

Run the web UI + Rust API locally (`http://127.0.0.1:5173`, API on `127.0.0.1:8788`):

```bash
npm run dev
```

Run the full Tauri desktop app with hot reload:

```bash
npm run desktop:dev
```

Run without a Cloudflare account (boots a local SeaweedFS S3 server in `.local-s3`):

```bash
npm run local
```

Run Rust and TypeScript unit tests:

```bash
npm test
```

Run the Chrome extension tests:

```bash
npm run extension:test
cargo build --offline --manifest-path src-tauri/Cargo.toml --bin r2lab-api
npm run extension:bridge
# Optional real-Chrome UI test:
npm run extension:browser
```

Package macOS `.app` and `.dmg` bundles (outputs to `src-tauri/target/release/bundle/`):

```bash
npm run desktop:package
```

### Bucket CORS Policy

Direct browser/desktop uploads require a bucket CORS policy that allows the app origin and exposes `ETag` (required for multipart completion). You can also apply this directly inside LinkR2 via the bucket **CORS** dialog:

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

---

## Architecture

```text
Desktop / Browser UI ── /api ──> Embedded Rust API (r2lab-api) ── S3 & CF API ──> Cloudflare R2
        │                             (vault, quotas, signing)
        └── presigned PUT / GET ───────────────────────────────────────────────> Cloudflare R2
```

- **Zero Node sidecar**: `src-tauri/` hosts both the Tauri v2 shell and the Axum HTTP API (`r2lab-api`), holding the in-memory vault key, signing SigV4 requests, encrypting local thumbnails, and enforcing local quota guardrails.
- **Direct data plane**: File bytes travel directly between the UI and R2 via short-lived presigned URLs (with `Content-Length` bound on uploads).

```text
src-tauri/src/     Rust backend (Axum API, scrypt/AES-GCM vault, S3/SigV4,
                   Cloudflare Analytics, lifecycle, thumbnails, ZIP archive,
                   quick upload, macOS Touch ID / Keychain / hotkey)
src/               React + TypeScript + Tailwind CSS v4 + shadcn/ui
  hooks/           Feature state (connections, listing, uploads, usage, search, vault)
  components/      Screens, dialogs, file browser, rich previews
  lib/             API client, upload engine, caches, formatting, unit tests
scripts/           Local SeaweedFS runner, macOS packaging, SigV4 verification
docs/              Product spec and screenshots
```

---

## Security Notes

- The local API binds strictly to `127.0.0.1` and rejects non-loopback `Host` headers and cross-origin mutating requests.
- The vault file (`0600`) is encrypted with `scrypt` + `AES-256-GCM`; the master key stays in backend memory only and is wiped on lock. Back up your vault — there is no password recovery.
- `.env`, `.data/`, and `.local-s3/` are gitignored.

---

## Font & License

- **Font**: Native system UI (`SF Pro Text` / `PingFang SC`) and monospace (`SF Mono`), with [Instrument Serif](public/fonts/OFL.txt) (SIL OFL) for display headlines.
- **License**: [MIT](LICENSE)
