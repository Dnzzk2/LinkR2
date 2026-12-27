# LinkR2 产品与全栈工程 Review 报告

> **审查视角**：10 年产品经理 + 全栈 / 系统架构师
> **审查范围**：产品规范（`docs/PRODUCT.md`）、桌面 UI 界面与交互链路、Rust / Axum / Tauri 后端（`src-tauri/`，~2.2 万行）、React 19 前端（`src/`，~5.9 万行）、Chrome MV3 扩展（`extension/`）、构建与打包分发链路（`scripts/`、`.github/workflows/`）
> **基线验证**：`npm run typecheck` 通过；Web 单测 166/166、Extension 单测 14/14、Rust 单测 124/124 全部通过；生产 `dist/` 实测体积 29 MB（其中 `dist/assets` 12 MB，`public/fonts` 12 MB）

---

## 0. 总体评价

### 核心亮点与产品壁垒
1. **差异化清晰的产品定位**：传统 S3/R2 客户端（Cyberduck、Transmit、R2 Web 控制台）缺乏本地素材管理与快捷图床能力；图床工具（PicGo、uPic）发完即弃、缺少资产视图与额度风控；本地素材管理工具（Eagle）不懂对象存储、CDN 与账单。LinkR2 将 **「本地灵感库（Local Spaces）+ R2 存储桶控制台 + 全局快捷上传 / Chrome 采集器 + Cloudflare 免费额度护栏」** 融合进同一套 macOS 原生质感桌面壳，切中了独立开发者、设计师和创作者的高频工作流。
2. **高于同类开源项目的工程基础**：
   - 单一 Rust/Axum 内嵌后端（无 Node sidecar），前端不接触 R2 密钥（短效 Presigned URL + `Content-Length` 签名绑定）。
   - 乐观列表更新 + 本地用量 Overlay 弥合 Cloudflare Analytics 小时级延迟。
   - 针对 S3 HTTP 200 内嵌 `<Error>` XML 的确认机制、冲突预检和 304 项自动化测试覆盖。

### 当前关键阶段判断
项目正处于从 **「精致的个人作品（v0.1）」向「可规模分发、抗万级资产、安全闭环的成熟桌面产品（v1.0）」** 跨越的临界点。最主要的短板集中在四个方面：
1. **冷启动漏斗与「本地优先」产品叙事冲突**，首次价值感知（Time-to-First-Value）阻力过大；
2. **R2 存储桶浏览器缺失表格列表视图与排序能力**，削弱了运维与对象检索效率；
3. **全量 JSON 文件持久化 + 无缓存全文件 SHA-256 重算**，在千/万级本地文件下会出现严重 I/O 瓶颈与并发写竞态；
4. **桌面端 `127.0.0.1` HTTP 环回接口存在未鉴权的 Touch ID 会话劫持与本地 SVG 同源 XSS 风险**。

---

## 1. 产品经理视角（PM Review）

### 1.1 冷启动转化漏斗割裂：「本地优先」被强制密码库拦在门外
- **现状证据**：
  - 应用内专门设计了本地优先欢迎页 [AppLocalFirstWelcome.tsx](../src/components/AppLocalFirstWelcome.tsx#L19-L39)（*“无需配置 R2，即可采集、整理、预览和搜索本地素材”*）。
  - 但实际冷启动入口 [AppGate.tsx](../src/components/AppGate.tsx#L95-L279) 强制新用户先创建主密码（并警告无找回机制），再进入 3 步 R2 连接与额度引导（[Onboarding.tsx](../src/components/Onboarding.tsx#L92-L96)），只有点击右上角弱化的「跳过引导」才能进入本地空间。
  - 叠加 [README.md](../README.md#L9) 中未公证 DMG 触发 macOS Gatekeeper 拦截（需手动进入隐私设置或执行 `xattr -dr com.apple.quarantine`），首次启动流失率会极高。
- **优化建议**：
  1. **延迟密码库初始化（Lazy Vault Init）**：首次打开免设主密码，直接进入本地空间并支持配对 Chrome 扩展采集到本地文件夹；仅在用户首次点击「添加 R2 连接」保存云端密钥时，再弹出主密码 / Touch ID 初始化（并考虑提供 macOS Keychain 托管作为零记忆负担默认选项）。
  2. **引导首屏显式双路径分流**：将首屏改为并列入口卡片——「先作为本地灵感库使用（0 配置）」与「连接 Cloudflare R2」。
  3. **打通分发信任链与自动更新**：在 [package-macos.sh](../scripts/package-macos.sh#L90-L92) 与 [build-dmg.yml](../.github/workflows/build-dmg.yml#L32-L50) 接入 Apple Developer ID 签名、Notarization 公证及 `tauri-plugin-updater`，避免每次发版重走 Gatekeeper 绕过流程。

### 1.2 R2 存储桶浏览器缺少「列表/表格视图」与「排序」
- **现状证据**：
  - 本地空间 [LocalSpaceView.tsx](../src/components/LocalSpaceView.tsx#L73-L100) 支持图标网格 / 瀑布流 / 列表（表头排序）三态切换、5 维排序及缩放滑杆。
  - 云端存储桶 [FileBrowserView.tsx](../src/components/FileBrowserView.tsx#L533-L594) 仅渲染 [ObjectsGrid.tsx](../src/components/ObjectsGrid.tsx#L53-L92)，移除了表格视图且工具栏无排序控件。
- **业务痛点**：R2 存储桶常存放哈希长文件名（如 `e79ab0aacca84bcd...jpg`）、数据库备份、构建产物、JSON/日志。纯图标网格会截断长 Key，无法并排扫视字节大小与修改时间，也无法按「大小降序」快速排查存储大户或按「修改时间降序」确认最新上传。
- **优化建议**：
  - 为 R2 存储桶补回 **Grid / Table 双视图切换** 与 **客户端排序（名称 / 大小 / 修改时间 / 类型）**。
  - 当目录存在分页（`nextToken`）时，在表头明确标注“对当前已加载项排序”，避免误导用户以为是 S3 服务端全局排序。

### 1.3 「概览（Overview）」与「R2 用量（Usage）」信息架构重叠
- **现状证据**：
  - [OverviewPage.tsx](../src/components/OverviewPage.tsx) 与 [UsageCenter.tsx](../src/components/UsageCenter.tsx)（参见 [overview.png](overview.png) / [usage.png](usage.png)）约 70% 面积都在展示重复的 30 天存储/操作趋势图；左侧栏底部与桶底栏也重复展示存储额度；小基数增长时出现 `+6429.5%` 等高噪百分比标签；而核心的「账号详情与配额设置」在 `R2 用量` 页被图表挤在首屏下方。
- **优化建议**：
  - **概览 = 每日行动工作台（Actionable Hub）**：优先展示「最近上传/采集文件（一键复制链接/Markdown）」、「快捷上传目标与 Chrome 扩展在线状态」、「本地空间待上云变更数」、「未完成分片上传垃圾提醒（隐藏计费点）」，趋势图收敛为紧凑健康度摘要。
  - **R2 用量 = 账单与风控中心（FinOps）**：将按 Cloudflare 账号聚合的配额卡片与拦截策略上移至首屏；增加**超出免费额度后的预估美元账单**（按存储 \$0.015/GB-月、Class A \$4.50/百万次、Class B \$0.36/百万次实时折算）；起始基数过小（如 < 10 MB）时隐藏百分比增幅，仅展示绝对变化量（如 `+153 MB`）。

### 1.4 「本地空间 ↔ 云端关联」的心智模型与换机迁移盲区
- **现状证据**：
  - 本地空间和 R2 存储桶并列展示且带「仅本地 / 已上传 / 本地已修改 / 云端缺失」状态，用户易误判为类似 Dropbox / iCloud 的**双向自动同步**。
  - 所有上传关联回执仅存于本机 `local-index.json`（[local_spaces.rs](../src-tauri/src/local_spaces.rs#L167-L169)），既未纳入加密 Vault 备份，也未随文件夹持久化。换机、重装或跨设备同步素材文件夹后，所有云端关联与来源网页记录会丢失。
- **优化建议**：
  - 在引导与状态提示文案中强化 **「本地采集整理 → 手动发布/归档上云」** 的单向工作流心智。
  - 将 `local-index` 关联数据纳入加密备份导出包，或提供可选的目录内清单文件（如 `.linkr2/receipts.json`，仅保存相对路径、SHA-256 与公开 URL/Bucket Key，不含任何凭据）以支持跨设备迁移。

---

## 2. 全栈与系统架构视角（Engineering Review）

按风险与收益分级：**P0（安全漏洞与严重性能瓶颈）→ P1（可靠性与扩展性）→ P2（产物体积与长期可维护性）**。

### P0-1：本地空间列目录触发全文件重复 SHA-256 哈希风暴
- **位置**：[local_spaces.rs](../src-tauri/src/local_spaces.rs#L557-L634)
- **根因**：
  1. `list_directory` 每次打开或刷新目录时，先遍历 `local-index.json` 中该空间的**全部历史记录**（跨所有子目录），逐条调用 `resolve_safe_path`（执行 `canonicalize` + 逐级 `symlink_metadata` + `try_exists`）。
  2. 对当前目录下**每一个已有索引记录的文件**（即曾上传或采集过的每个文件）或大小匹配缺失记录的文件，无条件调用 `fingerprint_file(&path)` **全量读取磁盘文件（最高 50 MiB/文件）重新计算 SHA-256**，紧接着再次调用 `probe_image_dimensions(&path)` 打开文件读取图片头——**零 `(size, mtime_ns, inode)` 元数据缓存**，且直接运行在 Tokio 异步工作线程上。
  3. 实测推算：若目录内有 500 张已上传的 10 MB 照片，每次进入或刷新目录将同步读取并哈希 **5 GB** 磁盘数据。
- **修复建议**：
  - 为每个已索引文件缓存 `(size, mtime_ns) -> (sha256_fingerprint, width, height)`，元数据未变化时直接命中缓存（0 文件内容读取）。
  - 将目录枚举与指纹校验移入 `tokio::task::spawn_blocking`，并结合 `notify` crate 监听当前活跃空间做增量变更通知。

### P0-2：桌面端 Loopback HTTP 安全边界漏洞
- **位置**：
  - Touch ID 鉴权绕过：[api.rs](../src-tauri/src/api.rs#L856-L930)、`guard_local_request`（[api.rs](../src-tauri/src/api.rs#L348-L383)）
  - 本地 SVG 同源 XSS：[api/local.rs](../src-tauri/src/api/local.rs#L369-L396)、[tauri.conf.json](../src-tauri/tauri.conf.json#L31)
  - 端口回退权限失配：[api.rs](../src-tauri/src/api.rs#L24-L25)、[default.json](../src-tauri/capabilities/default.json#L15-L21)
  - Windows 命令注入：[api.rs](../src-tauri/src/api.rs#L447-L477)
- **风险详情**：
  1. **[HIGH] Touch ID 会话劫持**：`POST /api/vault/unlock/biometrics` 不校验 `DESKTOP_SYNC_SECRET`，且 `guard_local_request` 在缺失 `Origin` 头时直接放行。本机任意进程（恶意脚本、其他本地用户）可直接 POST 该端点触发系统原生 Touch ID 弹窗（*“解锁 LinkR2”*）；用户若误触指纹确认，攻击者将直接获得 7 天有效期的 `Set-Cookie: r2lab_session=...`，进而访问 `/api/vault/backup`、全部 R2 存储桶和 `/api/local/file`。此外 `/api/vault/lock`、`/api/vault/setup`、`/api/desktop/window` 也未校验桌面令牌。
  2. **[HIGH] 本地空间 SVG 存储型 XSS**：R2 缩略图接口对 `image/svg+xml` 添加了沙盒 CSP，但 `/api/local/file` 直接以 `Content-Type: image/svg+xml` 返回原始字节且无 CSP / `Content-Disposition`，同时 `tauri.conf.json` 设置 `"csp": null`。一旦包含 `<script>` 的本地 `.svg` 被直接打开或嵌入，将在 `http://127.0.0.1:8788` 同源执行脚本，接管已解锁会话和 `__TAURI_INTERNALS__`。
  3. **[HIGH - Windows] `desktop_open_external` 命令注入**：Windows 分支仅检查 `http://` / `https://` 前缀后直接执行 `cmd /C start "" <url>`，未过滤 `&`、`|`、`%VAR%` 等 Shell 元字符。
  4. **[MEDIUM] 宽泛 Origin 与端口回退失配**：`is_allowed_origin` 允许 `127.0.0.1`/`localhost` 任意端口（同机其他本地端口在浏览器模式下共享 Cookie）；`8788` 被占用回退到 `8789..=8795` 时，`capabilities/default.json` 未放行对应端口会导致 Tauri 窗口能力失效；`guard_local_request` 未拒绝缺失 `Host` 头的 HTTP/1.0 请求。
- **修复建议**：
  - Tauri 桌面模式下，对 `/api/vault/unlock/biometrics`、`/api/vault/setup`、`/api/vault/lock`、`/api/vault/backup/restore` 及 `/api/desktop/*` 强制校验常量时间比对的 `X-LinkR2-Desktop-Token: <DESKTOP_SYNC_SECRET>`（更彻底的演进方向是将桌面内部 API 迁移至 Tauri Custom URI Scheme `linkr2://localhost`，仅在开启扩展配对时于环回端口监听 `/api/capture/*`）。
  - 为 `/api/local/file` 与 `/api/buckets/{bucket}/object/content` 统一增加 `Content-Security-Policy: default-src 'none'; sandbox` 和 `X-Content-Type-Options: nosniff`，并在 `tauri.conf.json` 配置严格的全局 CSP。
  - 将 `is_allowed_origin` 收敛为当前实际监听端口（开发模式额外允许 Vite 端口），并强制要求 `Host` 头。
  - 用 `tauri-plugin-opener` 替代手写 `cmd /C start` 与 `osascript`。

### P0-3：全量 JSON 文件持久化无锁竞争与写入放大
- **位置**：[vault.rs](../src-tauri/src/vault.rs#L377-L388)、[local_spaces.rs](../src-tauri/src/local_spaces.rs#L179-L200)、[activity.rs](../src-tauri/src/activity.rs#L97-L145)、[ledger.rs](../src-tauri/src/ledger.rs#L68-L137)、[thumbnails.rs](../src-tauri/src/thumbnails.rs#L208-L382)
- **根因**：
  1. **`vault.json` 无文件锁且无内存缓存**：单次 HTTP 请求经常重复读盘反序列化 3–5 次 `vault.json`；并发写（如更新连接、绑定采集源、增删本地空间）共用固定临时路径 `vault.json.tmp`，存在并发覆盖（Lost Update）与 `rename` 竞态。
  2. **`activity.jsonl` 无界增长**：文件头注释声明“最多保留 200 条”，但 `record()` 持续追加从不截断/轮转，`list()` 每次将整个历史文件读入内存解析后再截取 200 条。
  3. **循环内 N 次全量重写与 `fsync`**：`local_spaces::move_entries`（[local_spaces.rs](../src-tauri/src/local_spaces.rs#L902-L972)）在 `for` 循环中逐项全量重写并 `fsync` `local-index.json`；批量删除/下载在循环中逐次读写 `usage-ledger.json`；每次写入缩略图都会执行 `sweep_locked` 遍历 `stat` 最多 1,000 个缓存文件；本地缩略图 `local_thumbnail` 缺少并发去重且临时文件名 `{name}.{pid}.tmp` 无线程/随机后缀，高并发下存在同文件竞态。
- **修复建议**：
  - 引入嵌入式 **SQLite（`rusqlite` `bundled` + WAL 模式，权限 `0600`）** 统一替代 `local-index.json`、`activity.jsonl`、`usage-ledger.json` 与 `thumbnails/index.json`（敏感列保留 `VaultKey` AES-GCM 加密）。
  - `vault.json` 保留独立加密文件，但在内存中引入 `RwLock<VaultState>` 缓存，所有写操作经单一写互斥锁 + 随机 `NamedTempFile` + `sync_all()` 原子落盘。

### P1-1：HTTP 客户端超时、流式内存上限与 S3 批量操作优化
- **位置**：[s3.rs](../src-tauri/src/s3.rs#L16-L200)、[cloudflare.rs](../src-tauri/src/cloudflare.rs#L107)、[metrics.rs](../src-tauri/src/metrics.rs#L480)、[usage.rs](../src-tauri/src/usage.rs#L479)、[api.rs](../src-tauri/src/api.rs#L1286-L1499)、[api.rs](../src-tauri/src/api.rs#L2384-L2439)、[archive.rs](../src-tauri/src/archive.rs#L126-L152)
- **问题与改进**：
  1. **超时与连接池治理**：`s3.rs` 全局 `reqwest::Client::new()` 未配置任何超时，TCP 半开连接会永久占用 `rate_limit.rs` 的 8 读 / 4 写信号量许可；`cloudflare.rs`、`metrics.rs`、`usage.rs`、`proxy_s3_put` 每次请求（甚至重试循环内）重建 `reqwest::Client`。应统一复用两个全局 Client（API 元数据 Client 设 `connect_timeout(5s)` + `timeout(30s)`；流式传输 Client 设分块 `read_timeout(30s)`），并统一配置 `redirect::Policy::none()`（同时防自定义 Endpoint `307` SSRF 及 `/api/s3-put` 协议降级）。
  2. **重试签名与等待上限**：`s3::send_response` 在重试循环外只做一次 SigV4 签名，且 `Retry-After` 无上限，大延迟重试会因超过 15 分钟签名窗口必定 403。应限制 `Retry-After` 上限（如 `10s`），并在每次重试重新签名，同时将 `500/502/504` 纳入幂等读操作重试集合。
  3. **OOM 防护与 Range 流式读取**：`GET /api/buckets/{bucket}/archive` 仅限 100 个文件但无总字节上限，将所有对象和整包 ZIP 同时缓存在内存 `Vec<u8>` 中（且 ZIP 偏移/大小强转 `u32`）；`/api/local/file` 与 `/api/buckets/{bucket}/object/content` 同样全量读入内存。建议改为流式输出（`tokio::fs::File` + `ReaderStream` 支持 HTTP `Range`）并为归档下载设置严格总字节预算（如 250 MiB）或流式 ZIP64 写入。
  4. **批量删除切换 S3 `DeleteObjects` & 分片清理分页**：`POST /api/buckets/{bucket}/objects/delete` 目前对最多 1,000 个 Key 串行发 1,000 次独立 `DELETE`，切换为 S3 单请求批量删除 `POST /?delete` 可将千文件删除从数十秒降至一次 RTT；为 `s3::list_multipart_uploads` 补齐 `IsTruncated` / `NextKeyMarker` 分页，避免超过 1,000 个残留分片时清理不全。
  5. **异步线程卸载与路径清洗边界**：将 `scrypt` KDF 与 32MP 图像转码移入 `spawn_blocking`；修复 `archive::strip_drive` 单次剥离导致的双盘符前缀绕过（`C:C:/Windows/evil.dll` -> `C:/Windows/evil.dll`）及文件名未过滤 `:`（Windows NTFS ADS）的边缘漏洞。

### P1-2：大目录前端 DOM 虚拟化与密钥内存零化（Zeroize）
- **前端渲染虚拟化**：[ObjectsGrid.tsx](../src/components/ObjectsGrid.tsx) 与 [LocalSpaceView.tsx](../src/components/LocalSpaceView.tsx) 当前无虚拟滚动（`useVirtualRows.ts` 已被移除）。当本地文件夹（后端无分页一次全量返回）或云端桶加载超过数千项时，同时挂载数千个含 Radix ContextMenu 与拖拽监听的复杂卡片会造成明显掉帧与内存飙升。建议引入 `@tanstack/react-virtual` 做行级虚拟化，并在条目数超过阈值（如 > 300）时跳过全量 FLIP `getBoundingClientRect` 测量。
- **密钥内存擦除与落盘收敛**：显式在 [Cargo.toml](../src-tauri/Cargo.toml) 引入 `zeroize`（当前仅在 `Cargo.lock` 中作为传递依赖），使用 `Zeroizing<[u8; 32]>` / `Zeroizing<String>` 替代易被编译器死存储优化消除的 `key.fill(0)` 与普通 `String` 密钥；将 `CapturePairing.token` 改为 `SealedSecret` 加密存储；将 `thumbnails/index.json` 中的明文桶名和 Object Key 改为 HMAC 摘要键。

### P2-1：前端构建产物瘦身（可削减 60%+）与依赖治理
- **Shiki 语法包瘦身（可立减 ~9 MB）**：[shiki.ts](../src/lib/shiki.ts#L3-L79) 仅白名单了 27 种语言 + 2 套主题，但通过全量入口 `import("shiki")` 导致 Vite 打出了 ~250 种语言与 60 套主题共 **12 MB** 静态资产（含 `emacs-lisp` 790 kB、`cpp` 785 kB、`wolfram` 262 kB 等），并迫使 [vite.config.ts](../vite.config.ts#L29) 放宽 `chunkSizeWarningLimit: 800`。改用 `shiki/core` 按白名单按需导入可大幅瘦身安装包。
- **中文字体切片（可减 ~8 MB）**：`public/fonts/` 占 **12 MB**（3 个完整 `ibm-plex-sans-sc` 文件占 11.2 MB），建议按 `unicode-range` 分片打包或提取常用字符子集。
- **依赖整理与安全替换**：将仅被 `scripts/` 引用的 `@aws-sdk/client-s3`、`@aws-sdk/s3-request-presigner`、`dotenv` 从 [package.json](../package.json#L31-L52) 的 `dependencies` 移至 `devDependencies`；将存在已知原型链污染/ReDoS 历史通告的 `xlsx@0.18.5` 替换为活跃维护版本或隔离至 Web Worker 解析。

### P2-2：Chrome 扩展隐私硬化、巨石文件拆分与强类型错误体系
- **Chrome 扩展**（[manifest.json](../extension/manifest.json#L29-L50)、[content.js](../extension/content/content.js)）：
  - 在 `web_accessible_resources` 中开启 `"use_dynamic_url": true`，防止外部网站通过探测静态扩展资源对用户进行扩展指纹识别。
  - 增加按域名禁用采集器的黑名单开关；将 4,891 行单文件 `content.js` 拆分为模块化源码（保持 `127.0.0.1` 请求严格通过 MV3 Service Worker 发起以规避 Chrome Private Network Access 限制）。
- **代码架构与测试补盲**：
  - 后端拆分 4 个超 1,800 行的巨石文件（[api.rs](../src-tauri/src/api.rs) 3,682 行、[s3.rs](../src-tauri/src/s3.rs) 2,185 行、[vault.rs](../src-tauri/src/vault.rs) 2,009 行、[local_spaces.rs](../src-tauri/src/local_spaces.rs) 1,881 行），将 [lib.rs](../src-tauri/src/lib.rs#L1-L24) 的 `pub mod` 收敛为 `pub(crate) mod` 清理已失效的死代码；引入 `thiserror` 强类型错误码替代 117+ 处 `Result<_, String>` 与脆弱的字符串 `contains("404")` 分支，同步解除前端 [i18n.tsx](../src/lib/i18n.tsx)（2,047 行）依赖后端中文文案做正则翻译的耦合；为 `api/local.rs` 与 `api/capture.rs` 补齐 Axum 路由级集成测试。
  - 前端收敛 [App.tsx](../src/App.tsx)（1,803 行）中堆积的弹窗状态至对应 Feature Context，并补充浏览器/桌面导航历史栈（支持鼠标侧键与 `⌘[` / `⌘]` 返回目录）。
  - 跨平台预留（若计划支持 Windows / Linux）：将 `vault.rs` 与 `thumbnails.rs` 中硬编码的 `$HOME/Library/...` 迁移至 Tauri 标准 `app.path()`，逐步用 Tauri 官方插件替代 `osascript` 与非 macOS 报错 stub。

---

## 3. 分阶段落地路线图（建议优先级）

| 阶段 | 周期建议 | 核心交付项 | 预期收益 |
| --- | --- | --- | --- |
| **Phase 1：安全止血与性能拔刺** | 1–2 周 | - [ ] `/api/vault/unlock/biometrics` 等敏感路由强制校验 `DESKTOP_SYNC_SECRET`<br>- [ ] `/api/local/file` 与 `tauri.conf.json` 补齐严格 CSP 与 `nosniff`<br>- [ ] `local_spaces::list_directory` 增加 `(size, mtime)` 哈希/宽高缓存 + `spawn_blocking`<br>- [ ] `vault.json` 增加内存缓存、写互斥锁与唯一临时文件原子写入<br>- [ ] 全局 `reqwest::Client` 补齐超时与禁重定向<br>- [ ] `shiki/core` 白名单按需导入，清理 `package.json` 开发依赖 | 消除高危本地提权与 XSS 漏洞；大本地文件夹刷新从数秒/GB 级读盘降至毫秒级；构建产物立减 ~9 MB |
| **Phase 2：冷启动转化与核心体验补完** | 2–4 周 | - [ ] 冷启动免密码直进本地空间，首次添加 R2 连接时延迟初始化 Vault<br>- [ ] R2 存储桶恢复 Table/List 视图与多维排序<br>- [ ] 重构「概览（行动工作台）」与「R2 用量（FinOps 成本预估）」信息架构<br>- [ ] 接入 macOS Developer ID 签名、Notarization 公证与 `tauri-plugin-updater`<br>- [ ] Chrome 扩展开启 `use_dynamic_url` 与站点黑名单 | 显著降低新用户首次上手流失率；补齐开发者对象管理高频刚需；消除发版升级摩擦 |
| **Phase 3：存储引擎升级与架构演进** | 4–8 周 | - [ ] 引入 SQLite（WAL, `0600`）替代 `local-index / activity / ledger / thumbnails` JSON 文件 + `notify` 文件监听<br>- [ ] R2 与本地空间列表/网格接入视口虚拟化（`@tanstack/react-virtual`）<br>- [ ] S3 批量删除切换至 `DeleteObjects`；归档与文件读取全面流式化 + `Range` 支持<br>- [ ] `zeroize` 内存擦除 + `CapturePairing` 加密存储<br>- [ ] 拆分前后端超千行巨石文件，落地 `thiserror` 机器错误码与 Axum 路由集成测试 | 平滑支撑万级本地与云端资产；消除大文件 OOM 与批量写入放大；建立可长期迭代的模块化架构 |
