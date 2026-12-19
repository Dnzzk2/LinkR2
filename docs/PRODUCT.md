# LinkR2 — Product Spec

Status: implemented. The shipping desktop app uses Tauri v2 with an embedded
Rust backend; desktop packaging is complete. Product decisions below describe
v1.

## 1. Product

A local-first desktop console for Cloudflare R2. Each user runs their own
instance, connects their own R2 account(s), and keeps credentials and usage data
on their machine.

The first version is intentionally single-tenant and has **no cloud user
system**. A later hosted/multi-user version can add accounts and tenant
isolation without changing the R2 connection model.

## 2. Decisions

| Topic | Decision |
| --- | --- |
| Deployment | Desktop app per user. Local web/dev server is the development shell. |
| Credentials | Local vault protected by a master password. |
| Usage data | Optional Cloudflare Analytics API token; otherwise local estimates. |
| UI | shadcn/ui neutral theme + system UI fonts; Instrument Serif for display headlines. |
| User system | Not in v1. Add later for hosted/multi-user mode. |
| Hard quota | App-level enforcement only; cannot block other clients. |

## 3. Non-goals for v1

- No central cloud backend, telemetry, or account registration.
- No multi-tenant isolation.
- No account-wide hard spend cap (Cloudflare does not expose one for R2).
- No server-side document conversion for previews.
- No recursive folder delete from the UI.

## 4. Desktop architecture

Shipping architecture: **Tauri v2 + an embedded Rust backend**.

- The Tauri shell hosts a single Axum API (`r2lab-api`) and serves the bundled
  React frontend from `dist/` over loopback; there is no Node runtime or sidecar.
- The Rust backend owns the encrypted vault, SigV4 signing, S3 access,
  Cloudflare API and Analytics calls, the local usage ledger, encrypted
  thumbnails, and the quota reservation book.
- The UI never receives R2 secrets; it only receives metadata and short-lived
  presigned URLs. API sessions are bound to the loopback interface, use a signed
  cookie, and reject cross-origin mutations.
- The same backend runs beside Vite during development and inside the packaged
  app for release builds. Development-only Node tooling is not shipped.
- The macOS shell adds Touch ID / Keychain, a global hotkey, a tray popover, and
  the native overlay title bar.

## 5. Accounts, connections, and data model

“Multi-account” means multiple local R2 connections, not multiple product users.
Group by Cloudflare account because R2 free-tier usage and billing are
account-level.

```ts
CloudflareAccount {
  id: string
  name: string
  accountId: string
  analyticsTokenCiphertext?: string   // optional, Account Analytics Read
}

R2Connection {
  id: string
  accountId: string
  name: string
  endpoint: string
  region: "auto" | "us-east-1" | ...
  accessKeyId: string
  secretCiphertext: string
  defaultBucket?: string
  defaultPrefix?: string
  quota: { storageGB: number; classA: number; classB: number }
  preferences: { uploadConcurrency: number; previewMaxMB: number }
  color?: string
}

UsageSnapshot {
  accountId: string
  day: string
  storageBytes: number
  classA: number
  classB: number
  source: "cloudflare" | "local"
}
```

v0 UI: a flat list of connections in the sidebar, with add, edit, test, delete,
and switch. A dedicated Usage Center groups connections by Cloudflare account,
with account-level quotas and manual upload targeting.
Add-connection flow: account name (local label) → Account ID/endpoint →
credentials → bucket (optional) → save.

Account identity must be visible wherever a connection appears: the local account
label when set, otherwise the masked account key. The account is an identity and
a grouping key, not a navigation level — one connection per account is the normal
case, and several connections on one account simply share the account quota.

## 6. Vault and security

- First run: set a master password. It is a local vault password, not a user
  account.
- KDF: scrypt (`N=32768, r=8, p=1`). Store salt + parameters.
- Encryption: AES-256-GCM per secret, random IV, authenticated data binds the
  secret to its connection ID.
- Storage: local `.data/vault.json` (mode `0600`); encrypted values only. A
  plaintext `.data/usage-ledger.json` (mode `0600`) stores monthly account
  operation counts, never credentials.
- Unlock: decrypt verifier, hold the key in sidecar memory, set an HttpOnly
  session cookie. Lock clears the key. No password recovery.
- The browser never gets secrets; `.env` is a development-only fallback.
- Bind loopback by default. Hosted mode requires HTTPS, `COOKIE_SECURE=1`,
  CSRF/Origin checks, and a real user/tenant model.
- CSP, sanitized previews, no telemetry, redacted logs, encrypted export.
- Quota is enforced in the sidecar before signing/writing. It does not constrain
  requests made by rclone, Obsidian, or other clients.

## 7. Usage, billing, and quota

R2 free tier (verify against [Cloudflare pricing](https://developers.cloudflare.com/r2/pricing/)):

- 10 GB-month storage
- 1M Class A operations / month
- 10M Class B operations / month
- Egress free

Recommended defaults with buffer: 8 GB, 800K Class A, 8M Class B.

Data sources (v0):

1. **Cloudflare GraphQL Analytics** (preferred, accurate): optional token with
   Account Analytics Read; query `r2StorageAdaptiveGroups` and
   `r2OperationsAdaptiveGroups`; account-level storage and operations for the
   current month.
2. **Local bucket scan + operation ledger** (fallback): sum object sizes in the
   current bucket and class A/B requests issued by this app in a monthly local
   ledger. The UI labels it as a local scan + ledger.

Enforcement (v0):

- Quotas are shared by Cloudflare account; the first check scans or queries
  account usage once and caches it for 5 minutes (concurrent syncs dedupe).
- Before presigned upload / multipart create: projected storage + operation
  budget. The user preference page controls whether uploads/copies/downloads/
  lists are blocked. Reads/lists are recorded in the local ledger; deletes are
  never blocked.
- Warn at 80%; hard stop uploads at 100%. Deletes remain allowed so the user can
  recover.
- UI: storage / Class A / Class B progress, source badge, quota editor, optional
  Analytics Token.
- Preferences page: observe / balanced / strict presets; per-action blocking
  (uploads, copies, downloads, lists); storage/Class A/Class B metric selection;
  warning and hard thresholds; unknown-usage allow/block. Cloudflare has no hard
  R2 spend cap, so these are app-level rules.
- Usage Center: one card per Cloudflare account, with its connections inside;
  cards keep the same height across synced, loading, and unsynced states so
  syncing never reflows the layout;
  account-level quota editor; manual upload routing. Uploads always stay on the
  active connection, bucket and folder; when an account reaches its local
  upload limit LinkR2 explains the account, bucket and reason instead of
  switching to another account.
- Local ledger records app-issued class A/B operations by account/month; presigned
  operations are counted as estimates because the actual S3 request is direct.
- Theme: light/dark, persisted locally; system preference on first run.
- Caveat: app-level requests only; other S3 clients bypass the quota. Downloads
  and lists are allowed by the balanced default, can be blocked by explicit
  preference, and deletes are always allowed. Account-level analytics is the
  source of truth; the ledger is a local estimate. Presigned URLs remain valid
  until expiry even after a policy change.

## 7.5 Caching and freshness

LinkR2 is optimistic where it can be and snapshot-cached where a network call is
expensive. Mutations, not page lifecycles, are the invalidation trigger.

- Client directory cache: 30 second TTL per connection/bucket/prefix. Manual
  refresh clears it. Mutations patch the current listing in place (delete,
  create folder, move, copy, folder delete), so they cost no extra `ListObjects`;
  uploads trigger one debounced refresh per batch instead of one per file.
- Client search cache: 60 second TTL per connection/bucket/prefix/query.
- Server snapshots: overview (300s), metrics (300s), and usage (300s). The
  overview is a composite of live bucket lists and Cloudflare Analytics and is
  cached as one payload; Cloudflare hourly buckets are read from the last
  completed hour so a partially aggregated current hour cannot paint a zero.
- Local usage overlay: successful upload/delete/copy/move activity records a
  per-account storage/object delta that is applied to cached usage and metrics
  reads until Cloudflare catches up.
- Successful content writes (upload, delete, copy, move, rename, metadata edit,
  quick upload, folder creation) clear the overview snapshot; the activity hook
  invalidates again after the overlay is updated. Bucket or connection CRUD,
  vault setup/unlock/restore, and lock clear overview, metrics, and usage
  snapshots.
- Cache invalidation never clears in-flight upload reservations. Only a full
  vault session reset does. Structural invalidation uses a dedicated
  `invalidate_snapshots()` path; `clear_cache()` additionally clears the quota
  reservation book.
- Bucket deletion is account-scoped: every connection to the same Cloudflare
  account drops the bucket from its list, and stale aliases, public base URLs,
  and a quick-upload target aimed at that bucket are removed.
- External freshness: the app calls a lightweight revalidate endpoint on
  bootstrap, on unlock, and when the window regains focus (60 second throttle),
  then re-lists buckets and clears stale snapshots. `GET /api/overview?refresh=1`
  and usage sync force a fresh Cloudflare Analytics read when needed; Analytics
  can still lag behind R2.
- Preview cache: text-like content in memory, keyed by connection, bucket, key,
  and ETag, never written to disk. Thumbnails are encrypted on disk with LRU
  eviction.

## 8. Preview matrix

All previews render in the browser; server never converts files.

| Type | Renderer | Notes |
| --- | --- | --- |
| Markdown | react-markdown + remark-gfm + rehype-sanitize | No raw HTML by default; Shiki code |
| CSV/TSV | table | Row cap |
| XLSX | SheetJS | Sheet tabs, row cap |
| JSON | tree view | Collapsible |
| Code | Shiki | Language + line numbers |
| PDF | browser PDF viewer | Presigned URL |
| Images | img | Presigned URL |
| Audio/video | media elements | Range requests |
| DOCX | docx-preview | Local renderer; links sanitized |
| HTML | source text only | Rendered HTML is intentionally degraded; never executed or framed |
| ZIP | listing only | No extraction; per-entry cap |

Large files: size caps, lazy-loaded renderers, download fallback.

## 9. UI direction

- Multi-select download builds one ZIP server-side and streams it to the
  browser, preserving keys relative to the current prefix. Batches are capped
  at 100 files; single files keep the direct presigned download.
- File and folder rows have context menus. Keyboard shortcuts: `Cmd/Ctrl+A`
  selects visible files, `Delete`/`Backspace` opens batch delete, `Escape`
  clears selection, `Cmd/Ctrl+Shift+E` downloads, and `/` focuses search.
- Search has two layers. Typing a term and pressing Enter runs a prefix search:
  one `ListObjectsV2` with `Prefix = currentPrefix + term`, one Class A request.
  The explicit "scan whole bucket" action runs a cancellable recursive scan,
  capped at 30 pages (about 30,000 objects), with a confirmation that explains
  the cost. Both modes cache results for 60 seconds, keyed by connection,
  bucket, prefix, and query, and the header shows scanned objects and request
  count.
- The browser tab title follows the current page, for example `Overview`,
  `images`, or `images / photos`, and prefixes running uploads with `↑N`.
- Upload supports selected files, folders via picker, and dragged directory
  trees. Relative paths are preserved; conflicts are resolved as overwrite,
  skip, or auto-rename before upload starts.
- UI is localized in Chinese and English. Server error messages are localized
  too: the API keeps returning Chinese text, and the client maps it through the
  same dictionary (with patterns for messages that embed values), so toasts and
  inline errors follow the active locale.
- A connection that cannot list buckets never blocks startup and is not
  reported inside the navigation. The sidebar only carries a status dot; the
  explanation lives on the landing screen as a single guidance card, because
  the usual cause (a token scoped to one bucket, so R2 denies ListBuckets) is a
  missing setting rather than a fault. Server responses carry a machine code
  (`list_buckets_denied`, `access_denied`, `credentials`) so the client can
  choose the wording and the shortest repair:
  pin the connection to the bucket the token can reach (one field, no new
  secret, the write doubles as the check and rolls back on failure), or create
  a token with ListBuckets. The same dialog is reachable from the card's two
  actions, which open the matching path, and the connection form explains the
  bucket field inline.
- The connection form documents how to create an R2 API token: which permission
  to pick, that the secret is shown once, and that scoping a bucket avoids the
  ListBuckets permission entirely. The locale is stored locally, defaults
  to the browser language, and can be switched from the sidebar, mobile menu,
  or login screen.
- Object details panel: key, size, ETag, content type, storage class, cache
  headers, and custom metadata via HeadObject. Account cards can have a local
  display name (email or label); Cloudflare account IDs remain canonical.
- Navigation is bucket-first: connection → bucket → file list. There is no
  separate “Files” tab; clicking a bucket always opens its files. The Usage
  Center lives in the footer utility area, and clicking any bucket returns to
  files.
- Connections are navigation groups, not a mode the user switches into. The
  sidebar shows every connection collapsed; expanding one lazily loads its
  buckets, and opening a bucket silently binds the credentials of the
  connection that owns it. The first screen is the Overview with every group
  collapsed, and a restored bucket expands only its own connection.
- The top bar keeps refresh and connection/bucket selection. The S3 endpoint is
  shown only in connection details, not in the main chrome.
- shadcn/ui default neutral theme, Tailwind v4, `@/` aliases.
- System UI fonts (SF Pro Text / PingFang SC) are used for the app; Instrument
  Serif is reserved for display headlines. Interface and monospace fonts are
  user-configurable.
- Bencho-inspired interactions, implemented ourselves (Bencho blocks are mostly
  Pro; use them as reference, not copied source):
  - Upload dropzone: drag physics, refusal when over quota.
  - Selection actions: floating batch-action pill.
  - Budget slider: quota thresholds with green/amber/red states.
  - Billing card: free-tier and cost breakdown.
  - Path panel / folder affordances, command bar, toast stack.
- Pick 2–3 signature interactions; keep the rest quiet.
- Remove the lab UI: handbook, stages, “step 3/5”, learning copy.
- Avoid decorative borders; use tonal surfaces, spacing, and shadows.
- Keep UI copy short: labels, actions, errors. Do not explain architecture in
  the app; put that in docs.
- Light/dark: implemented, persisted in localStorage, mobile menu included.

## 10. Obsidian plugin

Later phase. Share a TypeScript core for SigV4 signing, upload, listing, public
URL templates, and quota checks. Obsidian desktop can use `requestUrl` to avoid
CORS. Settings mirror a connection: endpoint, region, credentials, bucket,
prefix, public URL, compression.

## 11. Roadmap

1. **Foundation** (done): Tailwind v4 + shadcn neutral; login, shell, table,
   row menus, dialogs, upload queue migrated; legacy CSS and lab UI removed.
2. **Product shell** (done for v0): vault setup/unlock, encrypted credentials,
   add/edit/test/delete/switch connections, lock.
3. **Usage** (v0 done): Cloudflare Analytics sync, account-level grouping,
   shared quotas, local bucket scan + persistent operation ledger, warnings, and
   upload blocking.
4. **Previews** (done): markdown/xlsx/csv/json/code/docx/html/zip/pdf/media.
5. **Desktop**: Tauri shell + sidecar packaging, auto-update, signing.
6. **Hosted/user system** (only if needed): accounts, tenants, team permissions.
7. **Obsidian plugin**: shared core, upload workflow, image hosting.

## 12. Open decisions

- Tauri vs Electron final choice (Tauri recommended; validate sidecar packaging).
- ~~Light/dark/system default.~~ (done; persisted preference.)
- ~~Whether analytics sync is opt-in per account or per connection.~~ (done:
  account-level.)
- Whether to expose an “unsafe mode” without a vault password (not recommended).
