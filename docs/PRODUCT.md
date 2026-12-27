# LinkR2 — Product Spec

The desktop app uses Tauri v2 and an embedded Rust backend. The v0.1.1
candidate is pending the remaining interaction and integration checks. This section takes
precedence over the longer-term v1 targets below.

## v0.1.1 file operation contract

- Each mounted local directory owns a request lifetime. Only the newest response
  for the same space and normalized subpath can update it. Selection, preview,
  menus and pending confirmations belong to that mounted directory.
- Uploads establish a receipt ID and a case-sensitive upload ETag when available.
  HEAD observations are transient. Missing, changed and unverified are distinct.
  Previous receipts cannot become trusted from a read. The inspector shares the
  listing checks. Ambiguous remote locations require manual review.
- A local action submits the exact relative path, displayed version and intent
  per item. Restoring a trashed file or restarting requires a fresh confirmation.
  Whole-second timestamps require a content check. If that check is unavailable
  (including files over 50 MiB on coarse clocks), retain the file.
  Recheck identity before Trash. Archive also requires the uploaded
  original, matching ETag, saved receipt and a fresh local content check.
- Automatic cross-side deletion requires demonstrated atomic conditional DELETE
  semantics. No production provider is enabled. Only an explicitly selected
  loopback test server can exercise the linked path in debug builds. Cloud move
  and rename are blocked before copying. Users may explicitly copy and review
  the result before separately deleting the source.
- Direct bucket deletion compares the selected ETag, then sends DELETE with
  If-Match once. A provider that ignores it leaves a concurrent-write race.
  Report missing, conflict or uncertain results separately. Retain local files
  and upload history. Refresh and review remaining keys before retrying.
- [Acceptance evidence and rollback (Chinese)](v0.1.1-release.zh-CN.md)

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
| Usage data | Cloudflare API token with Account Analytics Read for metrics and Billing Read for billing dates. Local estimates support a manual billing day. |
| UI | shadcn/ui neutral theme, native SF Pro and SF Mono on macOS with system fallbacks, Instrument Sans wordmark and Instrument Serif display headlines. |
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
- The backend signs requests. Saved R2 secrets stay in the backend. The shell
  points its main and tray windows at the listener that actually bound a port
  between 8788 and 8795 on 127.0.0.1. Only the trusted top-level app page
  receives the per-launch token.
- The API validates Host and checks Origin and Fetch Metadata when present.
  Sensitive API calls require the desktop token. Unlocked routes also require
  the port-specific signed session cookie. Health checks and the extension's
  four independently authorized capture routes are exceptions.
- Native media elements use a short-lived URL for a single resource and need
  the current session cookie on every request, including each byte range.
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
  analyticsTokenCiphertext?: string   // optional, Account Analytics Read and Billing Read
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
  manualAnchorDay?: number  // 1–31, shared by the account
  preferences: { uploadConcurrency: number; previewMaxMB: number }
  color?: string
}

UsageSnapshot {
  periodStart: string | null
  periodEnd: string | null  // exclusive renewal timestamp
  periodSource: "subscription" | "billable" | "anchor" | "manual" | "unknown"
  periodIssue?: "noToken" | "accessDenied" | "timeout" | "unavailable"
    | "noR2" | "noCurrentPeriod" | "conflictingPeriods" | null
  storageBytes: number
  estimatedGBMonths: number | null
  sampleDays: number | null
  classA: number | null
  classB: number | null
  truncated?: boolean
  legacyOverlap?: boolean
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

- On first launch, create a local master password or restore a vault. Then
  choose a local folder or an R2 connection. Local folders work without R2.
- The vault uses scrypt (`N=32768, r=8, p=1`) and AES-256-GCM per secret.
  Writes lock the read-modify-write cycle, sync a unique temporary file and
  atomically replace the previous snapshot. LinkR2 uses 0700 for its own
  application directories and 0600 for state files on macOS.
- Saved credentials and thumbnail images are encrypted. Configuration such
  as connection names and local root paths can be read in the vault and its
  export. The local index, activity, daily ledger and thumbnail index can
  contain plaintext metadata. Treat them as private.
- The vault backup excludes the original folders, `local-index.json`, capture
  pairing and activity. Back up the local index separately to preserve local
  sources, receipts and manual ordering. Validate a backup before restoring.
- Unlock holds the key in backend memory. Lock revokes the session and media
  grants, clears the active key and pauses capture. Touch ID allows a single
  active prompt with a rate limit. There is no password recovery.
- The desktop app keeps a digest of the capture token. An older plaintext
  pairing is migrated on unlock. Pairing survives a lock and Quick Upload
  settings changes. Revoking, re-pairing, changing the master password or
  restoring a vault invalidates the previous grant. See the
  [extension guide](../extension/README.md) for site controls and permissions.

## 7. Usage, billing, and quota

The [Cloudflare R2 pricing page](https://developers.cloudflare.com/r2/pricing/)
lists a **Standard** free tier of 10 GB-month of storage, 1 million Class A
operations and 10 million Class B operations per month. Infrequent Access has
different charges. LinkR2 uses Billable Usage to identify billing dates only.
Storage estimates combine storage classes. Verify actual charges in Cloudflare.

### Billing period and observations

The Cloudflare API token [template](https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/)
includes [Account → Billing → Read](https://developers.cloudflare.com/billing/understand/billing-permissions/).
A known account ID scopes the account permissions. Otherwise, confirm the target
account in Cloudflare. Existing tokens need an explicit permission update or
replacement. S3 access keys and file operations do not require Billing Read.

1. Use the current R2 subscription period. If unavailable, look for a matching
   R2 record in Billable Usage v2. Read `BillingPeriodStart` and
   `BillingPeriodEnd` from the account's usage records. The charge period may
   cover only a single day. Exclude corrections and records for other accounts.
   When no explicit period is available, derive the monthly dates from the
   account's active metered subscriptions if they agree. Conflicting dates
   must be resolved before using an inferred period.
2. Follow the [Cloudflare billing policy](https://developers.cloudflare.com/billing/understand/billing-policy/)
   and [account billing FAQ](https://developers.cloudflare.com/billing/understand/faq/).
   The interval starts at the displayed UTC timestamp and ends at the next
   renewal, exclusively. A Dec 18 → Jan 18 cycle resets at the Jan 18 boundary.
   Preserve the original day when projecting across shorter months. Use the
   last day of a short month and restore the original day in the next month.
3. Cache confirmed dates per account for up to one hour, expiring at renewal.
   On temporary outages retain a still-current confirmed period. Retry failures
   after five minutes or immediately on manual sync. When automatic lookup
   fails, use the optional account billing day (1–31, UTC). Without one, show
   an unconfirmed period with a reason. Keep observed storage, leave cumulative
   values unknown and honor the user's unknown-usage policy.
4. The billing chart and quota checks use the same interval. Rolling 24-hour,
   7-, 14- and 30-day charts are independent. Split longer Analytics requests
   into contiguous windows of up to 30 days. At renewal an earlier completed
   hour can supply the current storage reading without contributing operations
   or daily peaks to the new period.
5. Cloudflare Analytics uses `r2StorageAdaptiveGroups` and
   `r2OperationsAdaptiveGroups`. Show the latest available storage separately
   from the accumulated estimate. Sum observed per-bucket daily peaks in
   bytes and divide by 30 and 1,000,000,000. Show sample days, flag truncated
   query results and leave the estimate unavailable when there are no samples.
   Analytics may lag and individual bucket peaks can occur at different times.
6. Without Analytics, LinkR2 observes scanned buckets and records its own Class
   A and B counts by account and UTC day. Local scans miss changes between
   scans and activity in other clients. An overlapping legacy monthly total
   is counted conservatively and marked as potentially high. New daily records
   can be regrouped when a billing day changes.

### Application limits

- New accounts default to 8 GB, 800,000 Class A operations and 8,000,000
  Class B operations. New policies warn at 80% and stop protected actions at
  90%. Preserve previously saved limits and policies.
- The Usage Center groups connections by account. The guard compares current
  bytes with the byte equivalent of accrued GB-month, uses the larger number
  and accounts for pending growth. This is a conservative application rule.
- Copies check source and destination versions and reserve positive growth
  before sending the request. A zero-growth overwrite still checks policy.
  Confirmed failures release reservations. Uncertain results retain a
  temporary reservation. Uploads stay on the chosen account and bucket.
- Check the Class B allowance per guarded HEAD or object GET attempt, including
  retries. Visible receipt verification can pause without blocking local
  browsing or issuing a new bucket scan. Direct presigned operations count as
  estimates because a client may never use the URL.
- Preferences control storage and operation metrics, unknown usage behavior
  and blocking for uploads, copies, downloads and listings. Balanced defaults
  allow downloads and listings. Deletion stays available. Existing presigned
  URLs may work until expiry and other clients can still incur charges.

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
- Cache successful receipt observations for five minutes with at most four
  concurrent checks. Recheck the local file, receipt identity and cloud version
  before reusing a link. A cached result cannot authorize a deletion.
- Keep text previews in memory. Encrypt thumbnail payloads on disk with a
  1,000-item, 50 MiB LRU budget and a 14-day idle expiry. Local requests for the
  same image and size share a render. Full scans run on unlock, cache inspection
  and periodic maintenance. A custom `THUMB_CACHE_DIR` is a parent for a private
  `linkr2-thumbnails` folder. Leave old files in the parent alone.

## 8. Preview matrix

The WebView renders documents. Rust streams local and R2 content and generates
bounded image thumbnails. A failed thumbnail request returns an error without
sending the full source.

| Type | Renderer | Notes |
| --- | --- | --- |
| Markdown | react-markdown + remark-gfm + rehype-sanitize | No raw HTML by default; Shiki code |
| CSV/TSV | table | Row cap |
| XLSX | SheetJS | Sheet tabs, row cap |
| JSON | tree view | Collapsible |
| Code | Shiki | Language + line numbers |
| PDF | browser PDF viewer | Session-bound local preview URL |
| Images | img | Session-bound URL with a no-script policy for SVG |
| Audio/video | media elements | Range requests |
| DOCX | docx-preview | Local renderer; links sanitized |
| HTML | source text only | Plain text attachment with a no-script sandbox |
| ZIP | listing only | No extraction; per-entry cap |

Large files: size caps, lazy-loaded renderers, download fallback.

## 9. UI direction

- Restore the last local space and relative folder independently of bucket
  discovery. Missing subfolders return to their space root. Use `⌘K` for
  Quick Jump and `⌘[` / `⌘]` to go back or forward. Lock clears session history.
- R2 grid and list share selection, preview, context menus and sorting. Sort
  only loaded entries by name, size, type or time with folders first. Local
  grid, list and gallery render a moving window of rows for large folders.
- From a local folder, upload the original, publish a processed JPEG or PNG
  as lossless WebP (up to 32 MP, maximum width 1920 px, EXIF/GPS removed),
  or archive the original after rechecking it. Preflight each batch of up to
  20 files, 50 MiB each. Manual actions work when Quick Upload is disabled.
- Results retain ten recent batches of downloads, cloud deletes, local Trash
  operations and regular uploads in the unlocked session. Show final filenames,
  paths and errors. A Finder reveal grant expires after 30 minutes and is
  bound to the saved file identity. Retry only known failures. A cloud delete
  retry requires fresh confirmation and keeps the original version condition.

- Downloads ask for a destination: an existing local material folder (local
  space plus subfolder) or another local folder. Each object streams from R2
  directly to disk. Single files keep their basename and batches preserve keys
  relative to the current prefix. Existing files are never overwritten (a
  numbered suffix is added), and batches are capped at 100 files.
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
  connection that owns it. A restored bucket expands only its own connection.
  Users can work entirely within a local space.
- The top bar keeps refresh and connection/bucket selection. The S3 endpoint is
  shown only in connection details, not in the main chrome.
- shadcn/ui default neutral theme, Tailwind v4, `@/` aliases.
- The UI defaults to native SF Pro on macOS with PingFang SC for Simplified
  Chinese. Other platforms use the system UI font when SF Pro is unavailable.
  Paths, code, and telemetry use the system monospace font (SF Mono on macOS).
  Self-hosted IBM Plex Sans, IBM Plex Sans SC, and IBM Plex Mono remain available
  in Preferences. The LinkR2 wordmark uses an Instrument Sans subset, and
  Instrument Serif is reserved for display headlines.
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
5. **Desktop**: Tauri shell + embedded API packaging, auto-update, signing.
6. **Hosted/user system** (only if needed): accounts, tenants, team permissions.
7. **Obsidian plugin**: shared core, upload workflow, image hosting.

## 12. Open decisions

- Tauri v2 with an embedded Rust backend is in use. Signing, notarization and
  updater distribution still need release validation.
- ~~Light/dark/system default.~~ (done; persisted preference.)
- ~~Whether analytics sync is opt-in per account or per connection.~~ (done:
  account-level.)
- A future password-free local workspace would need separate storage, migration
  and lock behavior. Existing vaults and cloud credentials must remain protected.
