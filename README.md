# LinkR2

**English** · [简体中文](README.zh-CN.md)

LinkR2 is a local-first desktop console for Cloudflare R2, built with **Tauri v2**, **React 19**, and a single embedded Rust backend (`r2lab-api`). Credentials stay encrypted on your machine, and local material folders live alongside your cloud buckets in one app.

**[Download the latest macOS build »](https://github.com/Dnzzk2/LinkR2/releases/latest)** · **[Product spec](docs/PRODUCT.md)** · **[Chrome extension](extension/README.md)**

> **macOS install:** Open the release DMG and drag **LinkR2.app** to **Applications**. Builds are ad-hoc signed and not notarized, so Gatekeeper blocks the first launch with an **Apple 无法验证** / **Apple cannot verify** warning. Click **Done / 完成**, then go to **System Settings → Privacy & Security → Open Anyway**, authenticate, and open LinkR2 again. Requires macOS 12+ on Apple Silicon. If macOS still reports the app as damaged, run `xattr -dr com.apple.quarantine /Applications/LinkR2.app`.

## Features

- **Start locally**  Set a master password, then create or link a real folder without adding an R2 account. LinkR2 restores the last local folder even when bucket discovery is slow. Renaming, moving and deleting affect files on disk. Unlinking leaves them in place.
- **Cloud association**  LinkR2 checks visible receipts, caches successful checks for five minutes and pauses checks when the quota policy requires it. Reusing a link requires a fresh check of both the local file and remote version.
- **Browse and navigate**  Switch between a grid and a list in R2. Sort loaded entries by name, size, type or date. Use `⌘K` to jump to a recent location, local space, bucket or command, and `⌘[` / `⌘]` to go back or forward.
- **Uploads:** Presigned PUT for small files and concurrent multipart uploads for large files, with retry, resume, folder upload, drag-and-drop, and overwrite / skip / rename conflict handling.
- **Downloads and results**  Stream up to 100 objects into a chosen folder with relative paths and numbered suffixes on collision. The results panel keeps the last ten batches for the unlocked session. Copy the saved path, reveal a recent file in Finder, retry failed downloads or review eligible cloud deletions before retrying.
- **Previews:** Images, video, audio, PDF, Markdown, CSV/TSV, XLSX, JSON, code, DOCX, HTML, and ZIP, with inline editing and saving for text/code files.
- **Search:** Fast prefix search plus an explicit, cancellable whole-bucket scan that shows the Class A cost before it starts.
- **Metadata editing:** Edit `Cache-Control`, `Content-Type`, `Content-Disposition`, `Content-Encoding`, and custom `x-amz-meta-*` headers in place.
- **Bucket management:** Create/delete buckets, local aliases, public access (`r2.dev` and custom domains with DNS conflict checks), CORS policies, lifecycle rule presets, and incomplete multipart upload cleanup.
- **Usage and quotas**  Track storage, Class A and Class B by account with Cloudflare Analytics or local scans and a daily ledger. Choose a policy for uploads, copies, downloads and listings. LinkR2 keeps uploads on the selected account and allows deletions.
- **Quick Upload:** Global shortcut (`⌘⇧U` by default) or menu-bar tray uploads for clipboard images and copied files, with optional EXIF stripping, resizing, WebP/JPEG transcoding, path templates, and Markdown / URL / HTML link copying.
- **Chrome extension** — Drag an image to a destination, Option/Alt-right-click it or use the context menu. Pause capture per site. See [extension/README.md](extension/README.md).
- **Vault and security:** `scrypt` (`N=32768, r=8, p=1`) + `AES-256-GCM` local vault with Touch ID unlock, encrypted backup/restore, encrypted thumbnail cache, loopback-only API, and signed session cookies.

## Working with files in v0.1.1

- Local deletion moves only the selected local items to macOS Trash. A bucket deletion affects only the chosen objects and can break public links. Automatic linked deletion and cloud moves, including rename, are disabled while atomic conditional deletion remains unverified. Copy to the new key, check the destination, then select the source separately if you want to delete it.
- LinkR2 checks the selected ETag and sends a single conditional DELETE. A provider can ignore the condition. Avoid concurrent writes. If an operation partially completes or its outcome is unknown, inspect the item details and refresh the bucket before acting on the remaining keys.
- Old receipts lack a reliable upload baseline. A refresh cannot establish one. Use **View in bucket** to check the original location. Archiving uploads original bytes and requires a matching cloud ETag, saved receipt and unchanged local file before moving the original to Trash. An ETag alone does not verify byte equality.
- Refresh and confirm again after restoring a file or restarting. Files with whole-second timestamps require a content check. If such a file exceeds 50 MiB or cannot be verified, LinkR2 keeps it.
- See the [v0.1.1 verification and rollback notes (Chinese)](docs/v0.1.1-release.zh-CN.md) for current release limitations.

## Screenshots

| Overview | R2 usage |
| --- | --- |
| ![Overview](docs/overview.png) | ![R2 usage](docs/usage.png) |

| Activity | Local spaces |
| --- | --- |
| ![Activity](docs/activity.png) | ![Local spaces](docs/local-spaces.png) |

| Bucket browser | Vault unlock |
| --- | --- |
| ![Bucket browser](docs/files.png) | ![Vault unlock](docs/login.png) |

## Data freshness

- Listings are cached for 30 seconds per connection/bucket/prefix, searches for 60 seconds, and server-side overview, metrics, and usage snapshots for 5 minutes. Cloudflare's partially aggregated current hour is never used for storage or object counts.
- Successful writes invalidate the snapshots that depend on them; visible listings are patched in place where possible.
- A local usage overlay applies app-issued storage/object deltas until Cloudflare Analytics catches up.
- Bucket/connection changes, vault unlock/restore, and lock clear overview, metrics, and usage snapshots. In-flight upload reservations are preserved.
- External changes are revalidated when the workspace is entered or reloaded and when the window regains focus (60-second throttle). Overview background refreshes update data quietly; only an explicit **Refresh** replays the refresh animation.

## Storage and usage

- Local uploads preserve the original bytes and filename, adding a suffix on collision. Publishing creates a separate lossless WebP from JPEG or PNG (up to 32 MP, at most 1920 px wide, no EXIF/GPS). Archiving verifies the uploaded version and local file before moving the original to Trash. The limit is 20 files at a time, 50 MiB each. Turning off Quick Upload leaves these manual actions available.
- **Billing access**  The Cloudflare API token template includes [Account → Billing → Read](https://developers.cloudflare.com/billing/understand/billing-permissions/). For an existing token, add this permission in Cloudflare or save a replacement in **Usage & quota**, then click **Sync**. S3 keys are unaffected.
- **Billing dates**  LinkR2 checks the R2 subscription, R2 billable usage records and the account’s monthly billing anchor, in that order. For a renewal on the 18th, the app shows Dec 18 → Jan 18 in UTC. Usage at renewal belongs to the new period. If automatic lookup fails, set a fallback day or leave the period unconfirmed. Current storage stays visible when available, and period totals remain blank until the dates are known.
- Current storage and estimated GB-month are displayed separately. Daily peak samples may be incomplete. Only Standard storage qualifies for the free tier. Verify actual charges in Cloudflare.
- New accounts start at 8 GB, 800,000 Class A and 8,000,000 Class B operations, with an 80% warning and a 90% stop for protected actions. Copies reserve the expected increase in bytes. Object downloads and receipt checks count each attempt, including retries. Other clients can still incur charges.
- Back up both your files and `local-index.json` separately. The vault export omits local assets, capture sources, upload receipts, custom ordering and extension pairing. Keep the index private.

## Architecture

```text
React UI ── /api + launch token + session ──> r2lab-api (Rust / Axum)
                                               ├──> Cloudflare APIs & Analytics
                                               ├──> R2: presigned uploads, streamed reads
                                               └──> local folders: streamed downloads
```

- One backend, no Node sidecar. The Tauri shell and development server use the same Axum API.
- Direct upload URLs bind `Content-Length`. Private media previews use short-lived, session-bound local URLs with range support.
- Cloud-to-local downloads are streamed by the Rust backend into the chosen folder instead of being buffered in memory.
- The local index, activity log and daily ledger default to the folder beside the vault. Set `VAULT_PATH` to isolate a development vault. Otherwise LinkR2 reuses an existing `.data/vault.json` in the working directory or its parent before checking `~/Library/Application Support/LinkR2` and the legacy `r2-lab-desktop` directory on macOS.
- Packaged macOS builds cache encrypted thumbnails in `~/Library/Caches/LinkR2/thumbnails`. A custom `THUMB_CACHE_DIR` gets its own `linkr2-thumbnails` subfolder. Old entries in the parent are left untouched.

```text
src/                React + TypeScript UI
src-tauri/src/      Rust backend (vault, S3/SigV4, usage, local spaces, downloads)
extension/          Chrome Manifest V3 image-capture extension
scripts/            Local SeaweedFS runner and macOS packaging
docs/               Product spec, design notes, screenshots
```

## Development

Requirements: **Node.js 20.19+ / 22.12+** and **Rust (Cargo)**. Building the desktop app and native macOS features requires macOS.

```bash
npm install
npm run dev          # UI on 127.0.0.1:5173 + API on 127.0.0.1:8788
npm run desktop      # local production UI in the desktop shell
npm run desktop:dev  # Tauri desktop shell with hot reload
npm run local        # local SeaweedFS S3 mode, no Cloudflare account required
```

Configuration can be provided through a repository `.env` (see [.env.example](.env.example)); real environment variables always win.

The Tauri shell supplies its launch token automatically. With `npm run dev` or `npm run local`, open `http://127.0.0.1:5173/` and enter the per-launch code displayed in the terminal. The code stays in page memory, so a reload prompts again. The Vite proxy requires port 8788 to be free.

For a standalone API without a terminal, give `r2lab-api` a fresh `R2LAB_DESKTOP_TOKEN` (32 random bytes encoded as 64 hex characters) via the process environment. Send it in `X-LinkR2-Desktop-Token` only to the printed loopback API address. Authenticated routes also need the cookie returned by setup or unlock. Keep the token out of URLs, logs and browser storage.

### Tests

```bash
npm test             # Rust tests + web unit tests
npm run typecheck    # TypeScript checks
npm run test:web     # front-end unit tests
npm run desktop:test # Rust tests only
npm run build        # production front-end build
```

Extension tests:

```bash
npm run extension:test
cargo build --offline --manifest-path src-tauri/Cargo.toml --bin r2lab-api
npm run extension:bridge
npm run extension:browser # optional real-Chrome smoke test
```

### Packaging

```bash
npm run desktop:package   # outputs .app and .dmg (ZIP fallback) under src-tauri/target/release/bundle/
```

Pushes and pull requests run the `LinkR2 checks` GitHub Actions workflow (typecheck, web and extension tests, Rust tests and build).

### Bucket CORS policy

Direct uploads require a bucket CORS policy that allows the app origin and exposes `ETag` for multipart completion. Apply it from the bucket **CORS** dialog:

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

## Security

- The local API verifies the exact loopback host and port and checks the request origin. Sensitive API routes require the per-launch token. The health check and separately authorized capture API are exceptions.
- The vault protects credentials with `scrypt` and `AES-256-GCM`. Connection names, folder paths, receipt metadata and activity can be readable on disk. LinkR2 restricts its own directories to `0700` and state files to `0600` on macOS. Locking clears the active key and revokes the session. There is no password recovery.
- The backend signs R2 requests. Saved R2 secrets stay in the backend. Private media URLs require the session cookie and are scoped to the requested resource.
- HTML previews are not executed or framed, and Markdown previews are sanitized.
- Locking pauses extension capture (HTTP 423). Unlocking resumes it. Saving Quick Upload settings preserves pairing. Re-pairing, revocation, a master password change or a vault restore invalidates the previous grant. The extension can POST only to `/api/capture/status`, `/api/capture/targets`, `/api/capture/folders`, and `/api/capture/image`.
- `.env`, `.data/`, `.backup/`, and `.local-s3/` are gitignored.

## Documentation

- [Product specification](docs/PRODUCT.md)
- [December review progress and verification (Chinese)](docs/REVIEW-2026-12-25-PROGRESS.md)
- [Chrome extension](extension/README.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)
- [Quick Upload destination notes](docs/quick-upload-destination/README.md)

## License

The project is licensed under [MIT](LICENSE). Bundled fonts are licensed separately in [public/fonts](public/fonts/), and third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
