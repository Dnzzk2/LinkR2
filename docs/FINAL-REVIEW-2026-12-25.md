# LinkR2 最终复核与优化方案

> 日期：2026-12-25  
> 基线：`0901de5` + 当前未提交工作树（复核时工作树有大量改动，部分审查问题已在此前被修复）  
> 范围：产品、安全、配额/存储、后端、前端 UI/UX、微动效、扩展、分发与工程质量  
> 复核方式：逐条对照当前源码与运行/测试行为；未连接真实 Cloudflare/R2 做线上验证。  
> **验证范围**：`npm run typecheck` 通过；Web 单测 169 项通过；Rust 测试因当前会话工作区只读、无法写 `target/` 未在本轮重跑。

---

## 0. 先回答：Cloudflare R2 的计费周期

### 0.1 结论：你说得对，按账单周期，不按自然月

Cloudflare 的计费周期起点由账户的订阅/首次付费服务开通日决定，**不是每个自然月 1 日**。R2 是订阅型 add-on；Cloudflare 社区讨论中也说明，R2 从激活日起每 30 天结算一次前一周期用量。如果该账户此前已有付费计划，账单日可能沿用既有日期。最准确的周期应读取：

- `GET /accounts/{account_id}/subscriptions` 的 `current_period_start` / `current_period_end`；
- 或 Billable Usage API 返回的 `ChargePeriodStart` / `ChargePeriodEnd`。

所以更精确的表述是：**从 R2 激活日或账户既有账单日起算（以订阅的 current_period 为准），不是月初。** 若 R2 是该账户第一个付费/订阅产品，那么通常就是启用的那一天。

参考：

- [R2 Pricing](https://developers.cloudflare.com/r2/pricing/)
- [Cloudflare Billing FAQ](https://developers.cloudflare.com/billing/understand/faq/)
- [How Cloudflare billing works](https://developers.cloudflare.com/billing/understand/how-billing-works/)
- [List Subscriptions API](https://developers.cloudflare.com/api/resources/accounts/subresources/subscriptions/methods/get)
- [R2 免费额度的计费周期讨论（自 R2 激活日起每 30 天）](https://community.cloudflare.com/t/r2-free-tier-is-a-payment-method-required-on-the-free-plan/987997/2)

### 0.2 这直接暴露了项目里两个错误

**错误 A：窗口是 UTC 自然月。**

- `src-tauri/src/usage.rs:145-155` 的 `month_window()` 从当月 1 日 00:00 UTC 开始；
- `src-tauri/src/ledger.rs:93-104` 的 `period_info_at()` 同样按自然月重置；
- 因 `usage.rs` 查询 Cloudflare GraphQL 时使用这个窗口，`R2 用量` 页面、配额判断、本地账本都会与 CF 实际账单周期错位；
- `src/components/UsageCenter.tsx:791,800,809` 的“本月 · 存储/Class A/Class B”、`src/lib/i18n.tsx:598` 的“免费额度 / 月”文案都没有说明周期。

**错误 B：把“当前存储”当成“免费额度”。**

R2 的 10 GB 是 **10 GB-month**：按账单周期内每日峰值存储的平均值计算（`storage = 平均(每日峰值) / 30`）。项目当前把 `storageBytes`（当前对象总大小）与 10 GB 直接比较（`UsageCenter.tsx:162,374,791`，`usage.rs` 的 quota 也使用当前 storage）。两者不是同一指标：

- 当前存储低，不代表本周期峰值平均低；
- 当前存储高，也不一定已经超过 GB-month 免费额度（例如短时存放 15 GB 一天后删除）；
- 免费层只适用于 Standard 存储，Infrequent Access 不享受免费额度；项目目前没有区分存储类。

此外，Cloudflare 会把一些已通过认证但失败的请求计入操作数（例如条件 PUT 返回 412）。本地账本若只统计成功请求，会系统性低估；Cloudflare Analytics 才是权威来源。

### 0.3 修复方案

1. **账户模型新增账单周期字段**：`billing_period_start`、`billing_period_end`（可选，来自订阅接口或用户手动设置起始日）。没有权限/没有 Token 时回退为“UTC 自然月”，但 UI 必须显式标注“本地估算，可能与 CF 账单不一致”。
2. **用量查询、配额判断、本地账本全部使用同一周期**。`usage.rs`、`ledger.rs`、`metrics.rs` 统一注入周期；图表仍保留“最近 24h/7d/30d”作为趋势，与计费周期分开展示。
3. **UI 明确展示周期**：`计费周期 2026-12-05 → 2027-01-04 UTC · 还剩 N 天`；侧栏与用量页的“10 GB”改为“免费额度（GB-month）/ 当前存储”两项，不再混用。
4. **本地账本改为按天存储**（见第 4 节），这样才能在用户修正账单日后重新聚合，也不会因为改周期丢掉历史。
5. **本地配额守卫要保守**：周期均值与当前值都展示；上传/复制的拦截建议以 GB-month 估算+并发预留为主，并预留其他客户端写入的余量（建议默认 8 GB / 80 万 Class A / 800 万 Class B，与 `docs/PRODUCT.md:157` 的“推荐缓冲默认值”一致）。当前 `Onboarding.tsx:45-49` 默认 10 GB / 100 万 / 1000 万，`vault.rs:309-310` 默认 hard 100，余量不足。
6. 若要做费用预估：Standard 存储现价 $0.015/GB-month（2027-01 起新订阅 $0.0185），Class A $4.50/百万，Class B $0.36/百万；价格会变化，必须配置化并显示“估算”。不要用旧价格硬编码。

> 一句话：**“本月”这个词要从产品里移除，换成“当前计费周期”；“当前存储”和“GB-month”必须分开。**

---

## 1. 两份报告到底说得对不对

### 1.1 总体判断

- **astra6.3 的 REVIEW.md**：架构视角正确，P0 安全/性能问题准确，路线图合理。主要偏差：把 `tauri.conf` 的 CSP 当作 loopback 页面的修复；把 `DeleteObjects` 当作无条件替代；对 `zeroize` 的现状描述不完整；对本地缩略图问题略过时。
- **Gemini 的 LinkR2-review.zh-CN.md**：数据一致性与发布闸门问题准确、证据扎实，尤其 01–05。主要偏差：部分问题已在此前工作树中修复（双端删除、跨空间竞态、假 S3 fixture、检查器重复 HEAD）；“工程落地先扩展假 S3”已经完成；没有覆盖 CF 计费周期与 GB-month 这一层。
- 两份报告共同漏掉的：**计费周期/存储指标语义**、**数据目录与活动日志权限**、**侧栏/主区/浮层的无障碍与 reduced-motion 缺口**、**本地位置不恢复**、**下载结果中心缺失**、**扩展文档与实际行为相反**。

### 1.2 已修复/已过时，不要再重复做

| 项 | 报告 | 当前证据 | 判断 |
| --- | --- | --- | --- |
| 双端删除删错版本 | Gemini 01 | `src-tauri/src/api/local/deletion.rs` 版本绑定、`s3::check_version`、`delete_version`、`supports_conditional_delete`；UI 只有“仅移除本地” | 已通过**下线双端删除**解决；条件删除路径保留。不要在 provider 证明原子 If-Match 前恢复 |
| 本地已修改仍被双端删除 | Gemini 02 | `localDeletePlan` 只提交本地 intent；`current()` 校验 version+fingerprint；`LocalSpaceDeleteDialog` 只删本地 | 已修复 |
| 切换空间列表错位 | Gemini 03 | `src/lib/localListingRequests.ts` 的 generation + `result.space.id` 校验；`useLocalSpaceListing` 使用它 | 已修复 |
| 检查器再次 HEAD | Gemini 06 | `verifyLocalReceipt` 只在 `useLocalSpaceListing.ts:112` 调用；`LocalSingleInspector.tsx:47` 复用 `cloudChecksByPath` | 已消除；但每次进入目录仍全员 HEAD，见下 |
| 假 S3 固定返回 404 | Gemini 工程落地 | `extension/tests/bridge.test.mjs` 已支持有状态 PUT/HEAD/DELETE、If-Match、版本替换（约 44–80、540–610 行） | 已具备 |
| 删除对话框只显示前两条 | Gemini 02 | `LocalSpaceDeleteDialog.tsx` 在可滚动 details 中列出全部关联 | 已改；且双端入口已移除 |
| 本地索引原子写 | REVIEW P0-3 | `NamedTempFile` + `sync_all` + persist（`local_spaces.rs:215-233`） | 已做对；vault/ledger/activity 仍不是 |
| 目录枚举离开 Tokio 工作线程 | REVIEW P0-1 | `api/local.rs:160` 已用 `spawn_blocking` | 已做；哈希风暴仍在 |
| “查找丢失对象跨桶 LIST” | Gemini 06 | `relocate_receipt` 已直接 409；未见跨桶扫描路径 | 报告过时/当前不存在 |

### 1.3 仍成立，且要当作当前优先级

- 冷启动强制主密码、本地优先入口弱化（REVIEW 1.1 / Gemini 表格）；
- R2 浏览器没有表格视图与排序；`ObjectsTable.tsx` 在当前工作树被删除（REVIEW 1.2 / Gemini）；
- Overview 与 Usage 重复，额度设置入口过弱（REVIEW 1.3 / Gemini）；
- 本地空间与云端关联的心智模型未说明，`local-index.json` 不在加密备份里（REVIEW 1.4 / Gemini）；
- Loopback HTTP 的 Touch ID 会话劫持/未鉴权敏感接口（REVIEW P0-2）；
- 本地文件 SVG/HTML 同源 XSS 面、R2 对象全文读取无安全头（REVIEW P0-2）；
- `vault.json` 无锁/无缓存、固定临时文件（REVIEW P0-3）；
- 本地目录全量 SHA-256 风暴（REVIEW P0-1 / Gemini 07）；
- S3 超时/重试/重定向治理（REVIEW P1-1）；
- 预览/归档全文入内存、无 Range（REVIEW P1-1 / Gemini 07）；
- 后台校验 HEAD 无缓存、无配额；复制按新增字节 0 预留（Gemini 06）；
- “复制链接”不复核远端口；快捷图床关闭会拦住手动上传；原件/处理版语义未拆（Gemini 04/05）；
- 本地索引备份、下载结果中心、命令面板/搜索/历史、扩展配对文档（Gemini 表格 / UX 审计）；
- Shiki 全量、字体 12 MB、xlsx 0.18.5、依赖分层（REVIEW P2-1）；
- CI 只有手动 DMG、无 PR 闸门（Gemini 工程落地）。

### 1.4 需要修正或补充的结论

1. **只改 `tauri.conf.json` 的 CSP 不够。** 当前窗口加载的是 `http://127.0.0.1:{port}/`（`src-tauri/src/lib.rs:474-483`），不是在 Tauri 自定义协议下渲染的本地资源；`security.csp` 主要作用于 Tauri 自身协议加载的内容。真正要改的是 **Axum 返回 HTML/JS 时的 CSP 头**，或把页面迁移到 `tauri://`/自定义协议。两者可同时做，但不能只做前者。
2. **不要无脑切换 `DeleteObjects`。** 现在批量删除带版本校验逐 key 发 DELETE（`api.rs:2373-2430`）；`DeleteObjects` 是批量、低 RTT，但 S3 `DeleteObjects` 不支持每 key 的 If-Match 条件删除。若切换，就要接受并发写入窗口，与项目刚建立的版本安全目标冲突。正确方向是：以受限并发（如 8–16）发条件 DELETE，返回逐项结果；只有在用户明确接受“非版本绑定删除”的场景才用批量接口。
3. **`xlsx` 不能只“升到维护版本”。** 复核时 npm 最新仍是 0.18.5；修复版（0.19.3/0.20.x）由 SheetJS 官方 CDN 分发，不在 npm。要么改用官方 tarball/其他解析库，要么把它限制在 Worker/严格额度内；仅写“replace with maintained version”无法落地。
4. **`zeroize` 现状不是“完全没有”。** `VaultKey` 已有 `Drop` 里 `fill(0)`（`vault.rs:48-52`）；改用 `zeroize`/`Zeroizing` 仍有意义（防编译器优化、覆盖更多临时密钥/字符串），但优先级低于锁、权限、哈希风暴。
5. **`mkdir`/`list_directory` 已在 `spawn_blocking`；仍需把 `scrypt`、图像解码、`read_file` 的同步读盘、`process_asset_bytes` 移出异步线程。** 报告的“全都在异步线程”略粗，但方向正确。
6. **本地缩略图/缓存部分已修。** `Store` 有缓存、远程 inflight 去重；剩余的是本地缩略图无 inflight、`write_atomic` 的 `{name}.{pid}.tmp` 同进程并发冲突、每次 put 调 `sweep_locked`。降级为 P2。
7. **扩展配对正好相反。** 文档说“锁定/保存快捷图床设置会让配对失效”，实际是锁定返回 423、解锁自动恢复；只有改/恢复主密码、重新配对、显式撤销才失效（`capture.rs:165-171`、`vault.rs:548-553`、`api.rs:621,741`）。文档还少写了 `/api/capture/targets`、`/api/capture/folders` 两个已授权查询接口（实际路由见 `api.rs:154-157`）。

---

## 2. 最终问题清单（按优先级）

> 级别：P0=发布阻断/安全/资金/数据完整性；P1=高影响正确性、性能、核心体验；P2=工程质量与体验打磨；P3=后续。

### P0

| ID | 问题 | 证据 | 修复要点 |
| --- | --- | --- | --- |
| SEC-01 | 本机进程可调用未鉴权敏感接口；`/api/vault/unlock/biometrics` 可触发 Touch ID 弹窗并换取 7 天会话；`vault/setup`、`vault/lock`、`desktop/window` 也未保护 | `guard_local_request` 仅在 Origin 存在时校验（`api.rs:363-383`）；只有 `sync-session` 校验 `DESKTOP_SYNC_SECRET`（`api.rs:1061-1071`）；`vault_unlock_biometrics` 无 headers（`api.rs:849`）；`vault_lock` 无鉴权（`api.rs:3461`）；`desktop_window_action` 无鉴权（`api.rs:1030`） | 见第 3 节：所有 `/api` 加桌面 token；严格 Host/Origin；token 常量时间比较；长期迁到 Tauri 自定义协议；循环弹出限流 |
| SEC-02 | 本地 `.svg`/`.html` 以同源原始内容返回，无 CSP/nosniff/Content-Disposition；R2 object content 全文返回；`tauri.conf` `csp: null` | `api/local.rs:362-395`；`api.rs:2049-2075`；`read_thumb` 失败回退全文（`api/local.rs:432`）；`tauri.conf.json` security.csp null | 对所有预览内容加安全头；HTML 只作 `text/plain`/附件或 sandbox iframe；SVG 只在安全图片上下文显示；R2 对象用受控预览路由；全站 CSP 在 Axum 层实现 |
| QUOTA-01 | CF 计费周期被当成 UTC 自然月，配额与 UI 会与账单错位 | `usage.rs:145-155`；`ledger.rs:93-104`；`UsageCenter.tsx:791-809` | 读取订阅周期或手动起始日；统一用量/配额/账本/UI；显示周期区间 |
| QUOTA-02 | “10 GB 存储”与 CF 的 10 GB-month 不是同一指标；免费层只适用于 Standard | `UsageCenter.tsx:162,374,791`；`PRODUCT.md:152`；`usage.rs` 只用当前 `storageBytes` 做配额 | 分离“当前存储”与“周期峰值平均”；周期均值估算；标注估算/来源；处理 IA 存储类 |
| DATA-01 | `vault.json` 无内存缓存/写锁，固定 `vault.json.tmp`，无 fsync；并发写可丢配置或损坏 | `vault.rs:349-363,386-388`；仅 `UNLOCKED` mutex，无 VAULT 写锁 | 唯一临时文件 + 0600 创建 + fsync + 原子 rename；进程级写锁；`RwLock` 缓存；崩溃恢复/备份测试 |
| PERF-01 | 进入目录时为每个已索引文件全量重算 SHA-256（最高 50 MiB/文件），且全目录探测图片尺寸 | `local_spaces.rs:334-343,590-632,1407-1420` | 元数据版本缓存；目录加载只读元数据；哈希/校验按需对选中项执行；宽高缓存；见第 6 节 |
| UX-01 | 首次启动先强制创建主密码；本地优先入口只能在跳过引导后被发现 | `AppGate.tsx:96-97`；`VaultGate.tsx:33`；`Onboarding.tsx:139-147`；`App.tsx:1471-1478`；`local-index.json` 其实已经明文存储 | 拆出无密码本地模式；本地空间/回执移出 vault；首次添加 R2 时才要求主密码；Keychain/可选应用锁；见第 7 节 |

### P1

| ID | 问题 | 证据 | 修复要点 |
| --- | --- | --- | --- |
| QUOTA-03 | 目录每次加载为每条回执并发 HEAD（4 并发），无缓存；`verify_receipt` 不经过配额判断 | `useLocalSpaceListing.ts:75-140`；`api/local.rs` verify；`usage::record_operation('B')` 后无 assert | 按 (conn,bucket,key,version) 缓存校验结果 TTL；合并重复请求；只校验可见项；超预算时暂停并显示最近校验；用户“全部检查”前说明范围 |
| QUOTA-04 | 复制/移动传入 0 预期新增字节；临近额度也可复制 500 MB | `api.rs:2330,2464` 的 `assert_quota(..., Copy, 0)` | 以目标是否存在估算新增；占用预留；覆盖/并发/部分失败处理；移动区分净增与临时复制 |
| QUOTA-05 | 默认额度 10 GB/100 万/1000 万、hard 100，与产品文档“推荐 8 GB/80 万/800 万缓冲”不一致，没有给 CF 侧波动留余量 | `Onboarding.tsx:45-49`；`vault.rs:20-22,309-310`；`PRODUCT.md:157` | 新用户默认缓冲值；hard 默认 90%；文案说明“应用级守卫，不阻止其他客户端” |
| DATA-02 | 本地关联回执、来源 URL、自定义顺序不在加密备份中；换机/重装丢失全部云关联 | `local_spaces.rs:190-191`；`vault.rs:1540-1553`；`local-index.json` 独立 | 备份包包含 local-index（加密）；可选每空间 `.linkr2/manifest.json`（相对路径/fingerprint/桶/Key/URL，不含凭据）；重建向导 |
| DATA-03 | “复制链接”只验证本地版本，不复核远端是否存在；已 `missing` 仍成功返回链接 | `local_spaces.rs` 的 `reuse_receipt`；`useLocalSpacePromote.ts:113-133`；当前复用不查状态 | 状态拆成“曾上传/远端可用/本地已修改/暂未验证”；复制前显示状态与链接类型；缺失时提供重新上传/找回；扫描不完整要说清范围 |
| DATA-04 | 手动上传与快捷图床/发布处理版耦合：关闭快捷图床会拒绝本地手动上传；非归档路径会重编码 JPEG；原件与处理版未独立；前端提交前不显示超限项 | `quick_upload.rs:727-730`（`!cfg.enabled` 直接拒绝）；`quick_upload.rs` 的 `process_asset_bytes`；`local_spaces.rs:1489-1551` 的 20 项/50 MiB 限制 | 拆为“上传原文件（字节一致）”“发布处理版（显示格式/尺寸/元数据策略）”“归档原件”；独立开关菜单栏/快捷键/手动；提交前列出超限/跳过项；普通上传不默认写剪贴板；处理前确认 GPS/EXIF |
| PERF-02 | S3 全局 `reqwest::Client::new()` 无超时、跟随重定向；cloudflare/metrics/usage/proxy 每次新建 Client；重试复用旧签名；`Retry-After` 无上限；HEAD 不重试；`api.rs:1282` 也新建 Client | `s3.rs:18,148-220`；`rate_limit.rs:193-197`；`cloudflare.rs:105`；`metrics.rs:481`；`usage.rs:464`；`api.rs:1282` | 两个全局 Client（API 元数据/流式传输）；connect+total/read idle timeout；`redirect::Policy::none()`；每次重试重签；`Retry-After` 上限 10s；GET/HEAD 幂等重试；412/403 不重试 |
| PERF-03 | `/api/local/file`、`/api/buckets/{bucket}/object/content` 整文件读入内存，无 Range；`read_thumb` 失败回退整文件；归档把最多 100 个对象和整个 ZIP 同时放内存 | `api/local.rs:362-395`；`api.rs:2049-2075`；`api/local.rs:432`；`api.rs:1420-1498`；`archive.rs:13-16` 的 u32 字段 | 流式 + Range；视频拖动/大图预览；缩略图失败返回占位而非原文件；归档限总字节或流式 ZIP64；4 GB 溢出保护；`spawn_blocking` |
| PERF-04 | 批量删除 1000 key 串行 DELETE；`list_multipart_uploads` 未分页；`strip_drive` 只剥一层、文件名未过滤 `:` | `api.rs:2373-2430`；`s3.rs:1378-1393`；`archive.rs:127-153` | 版本绑定场景用受限并发 DELETE 并逐项返回；仅非版本绑定用 DeleteObjects；分片 List 分页（IsTruncated/NextKeyMarker/NextUploadIdMarker）；路径清洗循环剥盘符、过滤 NTFS ADS |
| PERF-05 | 本地三视图全量渲染；R2 网格只是增量渲染（180/批）而非虚拟化；千级目录大卡顿风险 | `LocalSpaceGridView.tsx`/`LocalSpaceListView.tsx`/`LocalMasonryWall.tsx` 全 map；`ObjectsGrid.tsx:884-900,1512` | 先做 1k/10k 基准；本地大目录用虚拟列表；R2 表/网格虚拟化；FLIP/View Transition 对超阈值跳过；不要先猜后做 |
| UX-02 | R2 桶浏览器只剩网格，无表格与排序；长哈希 key 无法扫视大小/时间 | `FileBrowserView.tsx:565-614`；`ObjectsGrid.tsx:862-877`；`ObjectsTable.tsx` 已在工作树删除 | 恢复 Grid/Table 切换；本地已有排序组件可复用；排序清楚标注“仅对已加载项”或在加载全部前禁用；大桶用名称/前缀排序（服务端可用） |
| UX-03 | ⌘K 实际是跳转，不含本地空间/文件/动作，却叫“搜索”；本地状态筛选藏在排序菜单；没有前进后退历史；本地空间位置不恢复 | `CommandPalette.tsx:59-172,225`；`LocalSpaceToolbar.tsx:101-118`；`location.ts:19-45` 仅 R2；`App.tsx:861-872` | 先把 ⌘K 文案改为“快速跳转”；把本地空间、最近位置、动作纳入；搜索框显示范围；状态筛选独立可见；加 ⌘[/⌘] 历史与本地位置持久化 |
| UX-04 | 下载只提示数量，不告诉最终文件名，不能“在 Finder 中显示”；批量失败无“只重试失败项” | `useDownloads.ts:127-143`；后端已返回 `name/relativePath`（`download_to_folder.rs:181-190`）；`api.ts:998` reveal 只支持 space | 操作结果中心：最终名、重命名标记、Finder/复制路径、失败清单、仅重试失败项；上传/删除复用同一结果中心 |
| UX-05 | 扩展文档与实现相反；可调用接口少写；锁定被描述为“失效”实际是暂停；保存设置实际不影响配对 | `README.md:147`、`README.zh-CN.md:147`、`extension/README.md:27,30`；`capture.rs:165-171`；`api.rs:621,741`；`QuickUploadCard.tsx:247` | 三处文档按实现统一：锁定=423 暂停、解锁恢复；改/恢复主密码、重配、撤销才失效；列出四类采集接口；弹窗锁定态禁用采集并显示解锁指引 |
| SEC-03 | 应用数据目录 0755、`activity.jsonl` 0644；活动日志含 bucket/key；`vault.json.tmp` 写后 chmod，存在短暂明文窗口；usage-ledger/activity 固定 `.tmp` | 当前机器实测：`~/Library/Application Support/LinkR2` 0755，`activity.jsonl` 0644；`activity.rs` 以默认权限打开；`vault.rs:349-363`；`ledger.rs:70-84` | 数据目录 0700；所有数据文件 0600；创建时即 0600（OpenOptionsExt/NamedTempFile）；日志加密或至少限权；核心写操作 fsync |
| SEC-04 | 端口回退 8789–8795，但 capabilities 只放行 8788 与两个 Vite 端口；回退后窗口拖动/大小等 Tauri IPC 失败；多实例时 cookie 同名跨端口、初始仍加载 8788 | `api.rs:3549-3585`；`lib.rs:474-483`；`capabilities/default.json`；`session.rs:74` | 单实例插件或自定义协议；若保留回退，capabilities 放行全部端口；会话 token 按进程隔离/不依赖 cookie 端口；初始 URL 直接由 port 生成 |
| ENG-01 | CI 只有手动 `build-dmg.yml`，PR/push 不跑检查；发布为 ad-hoc 未公证；无自动更新 | `.github/workflows/build-dmg.yml` 只有 `workflow_dispatch`；README Gatekeeper 说明 | 增加 PR/push CI：typecheck、web test、cargo test、extension test+bridge、package smoke；公开发布接 Developer ID + notarize + Tauri updater；至少 Homebrew 渠道或明确说明 Gatekeeper 流程 |
| A11Y-01 | 网格/预览/命令面板可访问性缺口：R2 tile `outline-none` 无 focus-visible、无 aria-selected；本地网格/瀑布流不可键盘完整导航；预览翻页 `tabIndex=-1`；命令面板无 combobox/listbox 语义；原生 `title` 违反仓库规范 | `ObjectsGrid.tsx:602,720-744`；`LocalSpaceGridView.tsx:60-135`；`LocalMasonryWall.tsx:224-339`；`PreviewDialog.tsx:977-1002,1059-1081`；`CommandPalette.tsx:215-287`；`AppSidebar.tsx:335` | roving tabindex；aria-selected/focus-visible；键盘方向/Home/End；命令面板 combobox/listbox + aria-activedescendant；翻页恢复焦点环；title 改 Tooltip；见第 8 节 |

### P2

| ID | 问题 | 建议 |
| --- | --- | --- |
| DATA-05 | JSON 全量持久化：activity.jsonl 无界增长（注释说 200 条但 record 只 append、list 读全量）；usage-ledger 每次操作全量重写；move_entries 每项重写 local-index | 中期迁移 SQLite（WAL/0600/busy_timeout）；activity 设保留策略；ledger 批量/按天；索引一次批量更新；vault 保留加密小文件或独立 DB；见第 4 节 |
| DATA-06 | 本地索引/缩略图索引/`CapturePairing.token` 明文；`local-index` 有来源 URL、桶/Key | 敏感字段加密（AES-GCM/VaultKey）；或 SQLCipher；至少 0700/0600；UI 披露哪些本地数据是明文 |
| SEC-05 | `zeroize` 缺失；`VaultKey` 已有 Drop fill(0)，但 secret String 与临时密钥覆盖不全 | 引入 `zeroize`/`Zeroizing`；密钥类型 ZeroizeOnDrop；审计日志/备份路径；低优先于前面的锁与权限 |
| PERF-06 | 缩略图：`write_atomic` 用 `{name}.{pid}.tmp`，同进程并发可能撞；本地缩略图无 inflight 去重；每次 put 都 sweep | 唯一临时名（UUID/NamedTempFile）；本地 inflight；sweep 启动/定时，不在每次写；见第 6 节 |
| PERF-07 | 构建体积：Shiki 全量入口打出 335 个 JS chunk / assets 约 12 MB；CJK 字体 3 个约 11.2 MB；`@aws-sdk`/`dotenv` 在 dependencies；xlsx 0.18.5 | `shiki/core` 白名单导入；字体子集/分片/按语言加载；依赖移到 devDependencies；xlsx 走官方 0.20.x tarball 或换库并隔离 Worker；目标：安装包从 29 MB 逐步降到 <15 MB，首屏不变 |
| ENG-02 | 后端约 150 处 `Result<_, String>`、按字符串 `contains("404")` 分支；`i18n.tsx` 2123 行靠中文文案正则翻译；`api.rs` 3682 行等巨石 | 引入 `thiserror` + 稳定错误码；前端按 code 翻译；拆分 api/s3/vault/local_spaces；补路由级集成测试 |
| ENG-03 | 多处硬编码中文：至少 `InspectorDrawer`、`LocalSpacePromoteDialog`、`LocalSpacePlaceholders`、`AppHeader` 的 Finder 按钮 | 全部走 i18n；英文界面无中文残留；同步中英文；用测试或 grep 检查 |
| UI-01 | 字体 8 档、网格密度 R2 108/20 与本地 116/16、R2 选中黑底与本地品牌蓝、marquee 硬编码 #007AFF、kbd 样式不统一 | 收敛字号 4 档；统一选中/品牌/密度；marquee 用 `--brand`；kbd 按 AGENTS；见第 8 节 |
| UI-02 | 双层 blur（Dialog overlay + content）、light 24/22px 与 dark 无 blur 的层级差异、tooltip 800ms 延迟、`main.tsx` 的 `data-resizing` 无对应 CSS、toast 展开动 width/height/blur、手写 `animate-pulse` | 见第 8 节：先修性能与降低动效降级，再谈装饰；tooltip 400ms；单层 blur；响应 `data-resizing` 或删 JS |
| MOTION-01 | 动效 token 使用率低：约 36 处内联 `cubic-bezier(0.22,1,0.36,1)`、100+ 处内联毫秒；`--ease-overshoot`/`--ease-spring`/`--duration-lg` 未使用；`.view-mode-swap` 有规则无调用；本地重排 FLIP 无 reduced-motion；`motion.ts` 的 reduced-motion 是加载时快照 | 统一 token；删死代码；补本地 FLIP 降级；`matchMedia` 监听；见第 8 节 |
| ENG-04 | 扩展 `content.js` 4891 行、`manifest` 无 `use_dynamic_url`、`<all_urls>` 无站点黑名单 | 动态 URL 防指纹；站点黑名单/开关；模块化构建；最小权限评审；见第 7 节 |
| ENG-05 | 无真实 CF/R2 端到端与性能基线；未验证 Finder 废纸篓恢复、Windows/Linux 路径 | 补 1k/10k 目录、500 回执、大视频、锁/解锁、扩展的全流程；记录 p95 时间/内存/请求数；先测后优化 |

### P3（后续价值）

- 费用/账单中心（美元预估、预算提醒）；在完成计费周期与 GB-month 口径后再做。
- Windows/Linux 正式支持（先修 `cmd /C start` 注入、路径与权限模型）。
- Windows 的 `desktop_open_external` 使用 `open`/ShellExecute，不要拼 shell 字符串。
- 自动更新与崩溃上报的隐私边界（默认关闭遥测）。
- 更丰富的发布/引用模型（同一素材多次发布、引用关系、版本回滚）。
- 扩展内容脚本模块化后的测试与打包管线。

---

## 3. 安全设计：把本机攻击面关掉

**目标架构（建议）：**

```
主窗口 ──Tauri 自定义协议/IPC──> Rust 后端（内部 API，不走 loopback）
Chrome 扩展 ──带配对令牌的 /api/capture/*──> 仅监听/仅放行采集路由
开发模式 ──Vite 代理 + 仅 dev 的 token/allowlist──>
```

**短期（1–2 天，必要）：**

1. 所有 `/api/*` 除 `/api/health` 和 `/api/capture/*` 外，强制 `X-LinkR2-Desktop-Token`（由 Tauri 注入，或通过 IPC 从 Rust 获取）。token 比较使用常量时间；不要只放在 `window.__LINKR2_SYNC_TOKEN__` 里就当作唯一防线。
2. 拒绝缺失 `Host` 的请求；`Host` 必须是当前实际端口；`Origin` 只能等于当前 origin（开发模式才加 Vite 端口）；有 `Sec-Fetch-Site` 时只允许 `same-origin`/`none`；对无 token 的本机进程直接 403。
3. 立刻保护：`/api/vault/setup`、`/api/vault/unlock/biometrics`、`/api/vault/password`、`/api/vault/backup*`、`/api/vault/lock`、`/api/desktop/*`、`/api/quick-upload/pair`。对 Touch ID 弹窗加频率限制（不仅失败限流，成功触发也限）。
4. 单实例：使用 Tauri single-instance 插件；若保留多实例，capabilities 放行 8789–8795，并让会话 cookie/ token 按进程/端口隔离，否则端口回退会破坏窗口 IPC，且 cookie 同名会互相覆盖。
5. 数据目录 0700，所有文件 0600；vault 临时文件用唯一名字、创建即 0600、fsync 后 rename；活动日志/用量账本同样处理。
6. 外部打开链接改 `tauri-plugin-opener`/`open` crate；删除 Windows `cmd /C start` 拼串；URL 仅允许 http/https，拒绝控制字符。

**中期（1–2 周）：**

7. 把主窗口迁到 Tauri 自定义协议（`tauri://` 或 `linkr2://`）+ IPC；loopback 只保留扩展采集；这才从根本上解决本机进程、CSP、cookie、端口问题。
8. 全站 CSP 在 Axum 层输出，至少：`default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`。Shiki/Radix 需要 inline style，保留 `style-src 'unsafe-inline'`；上线前逐功能验证。对 `tauri.conf` 的 `csp` 同步配置（如果页面迁到 tauri 协议）。
9. 预览内容隔离：
   - 原始文件接口统一 `X-Content-Type-Options: nosniff`、`Content-Disposition: attachment`（除明确安全图片）；
   - SVG 只在 `<img>`/受控 SVG 渲染器内显示；HTML 用 `sandbox` iframe，禁止脚本/同源；或只提供文本预览；
   - R2 object 预览走受控路由，不反射任意 Content-Type；
   - 缩略图失败返回占位图/415，不回退整文件。
10. HTTP 客户端：两个全局 Client（元数据/流式），connect timeout 5s，API total 30s，流式 read idle 30s，`redirect::Policy::none()`；重试重签，`Retry-After` cap 10s，GET/HEAD 幂等重试，写操作不自动重试（除非明确幂等且带 If-Match）。
11. `scrypt`、image decode/encode、`fs::read`、本地目录枚举、归档压缩全部 `spawn_blocking`；`vault.json` 用进程级写锁 + `RwLock` 缓存。
12. 密钥：引入 `zeroize`，`VaultKey` 用 `ZeroizeOnDrop`；临时 `[u8;32]`/String 用完归零；`CapturePairing.token` 用 VaultKey AES-GCM 封装；本地索引敏感列（来源 URL、桶/Key）可加密；退出登录/锁定时清理。

**拒绝的做法：**

- 不要用 `allow_any_origin()` 或 `CORS` 放开所有来源；
- 不要把桌面 token 放进 URL query（会进日志/Referer）；
- 不要用 `dangerousRemoteDomainIpcAccess` 扩大信任；
- 不要为了“本地优先”把 R2 密钥明文落地。

---

## 4. 存储与数据模型设计

### 4.1 现在的结构

| 文件 | 内容 | 状态 |
| --- | --- | --- |
| `vault.json` | 连接、加密密钥、偏好、本地空间、配额、capture pairing | 密钥字段 AES-GCM；但写无锁/无缓存；本地空间路径/配置也在里面 |
| `local-index.json` | 空间/路径/fingerprint/来源/回执/排序 | 明文；0600；原子写已做；不在备份 |
| `usage-ledger.json` | 按账号-自然月的操作计数 | 明文；每次操作全量重写 |
| `activity.jsonl` | 操作日志 | 明文 0644；无界增长 |
| `thumbnails/index.json` + blobs | 缩略图缓存 | blob 加密；索引明文含 bucket/key |
| `quick-upload-history.json` | 最近快捷上传 | 0600；URL/Key |
| `window-state.json` | 窗口位置 | 非敏感 |

### 4.2 近期（不换存储引擎）

- **vault**：加进程级写锁 + `RwLock` 内存缓存；写用唯一 `NamedTempFile`、创建即 0600、`sync_all`、rename；启动/恢复时校验；失败回退备份。读路径不每次读盘。
- **activity**：保留上限（如 5000 条或 30 天），写入时追加，超过阈值后台压缩；读取只读尾部/索引；默认 0600。
- **usage ledger**：按天记录 `(account, day, class_a, class_b)`，而不是“一个 period 一个计数”；这样改计费周期时能重新聚合；写入合并/批量 flush（崩溃最多丢最近几秒，操作计数可接受；上传回执不能丢）。
- **local-index**：move/rename/批量删除一次事务内改完，不要每项全量重写；加载时不要逐文件全量哈希；回执写路径保留原子性。
- **thumbnails**：唯一临时文件；启动/定时 sweep；不每次 put sweep；本地缩略图加 inflight 去重；索引键用 HMAC/哈希，避免明文 bucket/key。

### 4.3 中期（SQLite，推荐）

引入 `rusqlite`（bundled）+ WAL + `0600` + `busy_timeout`，把 local-index / activity / ledger / folder order / thumbnail index 放进去，`vault.json` 仍可保留为小的加密秘密库，或一并迁移到独立 DB（密钥列 AES-GCM 封装）。**不要把 R2 凭据以明文放进 SQLite。**

建议表（示意）：

```sql
spaces(id PK, name, root_path, created_at)
assets(id PK, space_id, relative_path, size, mtime_ns, inode, dev,
       fingerprint NULL, width, height, content_type,
       source_url NULL, source_title NULL, captured_at NULL,
       UNIQUE(space_id, relative_path))
publications(id PK, asset_id, connection_id, bucket, key, upload_id,
             etag, uploaded_at, url_mode, is_public, created_at)
verifications(id PK, publication_id, checked_at, observed_etag,
              status, checked_by)
folder_order(space_id, folder_path, name, position)
activity(id PK, at, type, connection_id, bucket, key, status, size, error)
usage_daily(account_key, day, class_a, class_b, storage_peak, storage_samples)
quota_reservations(...)  -- 或保留内存结构 + 加密/恢复
```

优点：按路径/空间/时间查询，避免全量 JSON；事务保证 move/rename/delete 与回执更新一致；数据量到万级仍稳定。  
代价：迁移/备份/打包复杂度；需要 schema migration 与降级策略。  
建议：先修当前锁/权限/哈希/日志，再单独一个 release 做 SQLite 迁移，避免和 UI/安全修改混在一起。

### 4.4 备份与换机

- 加密备份包（2 MB 限制内）至少包含：`vault.json`（无 capture pairing）+ `local-index`（回执、来源、排序）+ 可选 activity。不要包含缩略图、presigned URL、capture pairing。
- 恢复时：若空间根路径不存在，显示“路径重定位”向导；不要把旧路径静默写回；回执按 bucket/key + fingerprint 重新关联，找不到就让用户确认。
- 可选 `.linkr2/manifest.json` 放在空间根目录（无凭据），便于跨机；必须明确 opt-in、不要默认写用户目录；只存相对路径/fingerprint/公开 URL/桶 Key；临时签名不持久化。
- 提供“重建关联”而非仅“重新上传”：扫描目标桶（明确范围/配额）→ 候选匹配 → 用户确认；同名同大小不能自动绑定，必须显示候选。

### 4.5 数据保留与隐私

- `activity.jsonl` 含桶/Key/错误信息，是本地隐私数据；限权 + 保留上限 + 文档披露。
- `local-index.json` 是明文本地索引；不要和“Vault 加密”混为一谈；UI 安全说明里明确“哪些本地文件是明文、哪些是密文”。
- `capture pairing` 是 bearer token；即使只允许采集，也要加密存储并支持“锁定即暂停/解锁恢复”的明确说明（当前文档写反了）。
- 所有数据文件/目录的权限统一：目录 0700，文件 0600；测试里加权限断言。

---

## 5. 配额与计费：具体落地

1. **周期来源优先级**：Cloudflare 订阅接口 → Billable Usage API → 用户手动起始日 → UTC 自然月（标注估算）。
2. **账号级模型**：`billing_period_start`/`end`、`period_source`、`manual_anchor_day`、`analytics_token` 状态、`usage_source`（cloudflare/local/estimated）。
3. **用量读取**：GraphQL 按周期取数；storage 需要“每日峰值平均”的周期估算；operators 统计要涵盖 List/Head/Copy/Put/Delete 等；本地回退按天账本聚合。
4. **配额评估**：同时考虑 (a) 当前/峰值存储的保守上界；(b) 周期 GB-month 估算；(c) Class A/B 周期计数；(d) 在途预留；(e) 预计本次操作新增字节。所有后台 HEAD/List 也进入预算，超预算时降级为“保留上次校验结果，暂停自动校验”，而不是阻止本地浏览/编辑。
5. **复制/移动**：以目标是否存在、覆盖与否估算新增存储；预留直到完成；覆盖不新增则只增 Class A；移动按净增 + 临时复制阶段请求；批量并发也要预留总计。
6. **UI**：
   - `R2 用量` 首页显示 `计费周期 2026-12-05–2027-01-04 UTC`、`还剩 N 天`、数据来源与“估算”徽标；
   - 三张卡分别显示“当前存储 / 周期均值（GB-month）/ 免费额度”“Class A：已用/免费”“Class B：已用/免费”；
   - “额度与 Analytics 设置”做成文字按钮/内联行，不只图标；
   - 图表标“趋势（最近 30 天）”，与周期分开；
   - 10 GB 免费额度只适用于 Standard，IA 要单独说明或明确不支持；
   - 额度不足时说明“哪个账号、哪个桶、触发了哪条策略、仍可主动换目标”，不自动跨账号切换（符合 `DEEPSEEK_R2_BUDGET_AND_STORAGE.md` 的产品选择）。
7. **准确性**：本地账本会低估某些失败请求（如 412）；Cloudflare Analytics 是权威。UI 始终保留“来源”徽标。
8. **费用估算（后置）**：只有在周期/指标口径正确后再做；按当前价格与日期，注明“估算，不含其他 Cloudflare 产品/税费/汇率”。

---

## 6. 性能与可靠性

### 6.1 目录加载（P0 性能）

**目标**：10k 文件本地目录，热缓存首批可交互 < 300 ms；冷启动 < 2 s；目录切换不重算全部哈希；内存受控。

做法：

- 目录枚举只读 `symlink_metadata`；不调用 `fingerprint_file`。用 `(dev, ino, size, mtime_ns, ctime_ns)` 作为版本；在索引中缓存 `fingerprint`、`width/height`，元数据不变直接命中。
- 哈希只在以下场景计算：上传后记录、删除/归档前确认、用户点“验证”、文件元数据变化或粗时间戳（HFS+ 恢复场景）。并且只对选中的文件。
- 图片宽高缓存；粗时间戳的 `snapshot_identity` 已做特殊处理，保留。
- `spawn_blocking` 已做；把 `read_file`、`scrypt`、图像解码/编码也移出异步线程。
- 文件监听 `notify` 作为后续增量；当前可先做手动刷新 + 30s TTL，避免为监听引入跨平台复杂度。
- 加载后后台校验回执只校验可见项/按需，结果缓存，避免每次进入目录都全员 HEAD。

### 6.2 网络

- 两个全局 Client，详见第 3 节。
- 不自动重试写请求；幂等读请求每次重签；`Retry-After` 有上限、总等待时间有预算、可取消。
- 大对象下载/预览流式 + Range；归档流式 ZIP64 或明确上限（如 250 MiB/100 文件，并在 UI 显示预算）。
- 批量操作：版本绑定的单对象操作使用受限并发并返回逐项结果；`DeleteObjects` 只用于无版本要求的场景；`ListMultipartUploads` 分页并显示“还有 N 个未完成分片”的账单风险。
- 请求日志/活动记录不要每操作全量重写 JSON；批量合并。

### 6.3 前端

- 1k/10k 列表：先测；超过阈值使用虚拟化；本地/云端一致。
- View Transition/FLIP 对大量节点：超过 ~90 项（FLIP）/300 项（VT）跳过；避免在切换时读取全部 `offsetLeft`。
- `backdrop-filter` 在侧栏/主区动画期间禁用（`html[data-shell-moving]`），并补上 `main.tsx` 已设置但无 CSS 的 `data-resizing`；或删掉无效 JS。
- 图表只在首次/数据变化时动画；hover 不重播；reduced-motion 直接终态。
- 首屏大图/缩略图 lazy + `decoding=async`；避免同时解码数百张。

### 6.4 构建体积

- Shiki：`shiki/core` + 显式语言导入（或 `@shikijs/langs` 白名单），不要 `import("shiki")` 全量 registry。目标是只在需要时加载 ~30 种语言，避免 250+ 语言/60+ 主题的 chunk。
- 字体：中文 3 个字重约 11.2 MB。可按语言加载/子集化/去掉一个中间字重（需设计确认）；避免预加载全部 SC。迁移字体时同步 `src/lib/fonts.ts`、`src/styles.css`、`index.html`、`src-tauri/src/vault.rs`、`extension`。
- 依赖：`@aws-sdk/*`、`dotenv` 仅用于脚本，移到 devDependencies；xlsx 见下。
- xlsx：npm 无修复版；用 `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`（或更新）锁定，或换库；解析放 Worker、限制行/列/文件大小、捕获异常；不要只跑 `npm audit fix`。
- 目标：安装包 29 MB → 逐步 < 15 MB；首屏 JS 不要因为 Shiki 全量而被撑大（当前语言 chunk 是懒加载，但资产总量仍占安装包）。

---

## 7. 产品与 UX

### 7.1 首次使用：本地优先，不等主密码

- 首屏改为两路径：**“只用本地（无需主密码）”** → 新建/关联文件夹 → 进入本地空间；**“连接 R2（需要保护密钥）”** → 设置主密码 → 连接表单。恢复备份作为第三入口，不藏在 setup 内部。
- 技术：把本地空间、回执、来源迁移出 vault，放进本地 workspace（SQLite/JSON）；本地模式用 Keychain 包裹的随机设备密钥或至少 0600 权限；首次添加 R2 才创建主密码，只加密凭据。可选“应用锁”（Touch ID / 密码）作为二次保护，不强迫本地用户。这个设计要同步改 `PRODUCT.md` 的“首次运行设置主密码”条款；否则代码与规格继续打架。
- 为什么合理：本地模式没有 R2 密钥可保护；当前 `local-index.json` 已经明文，主密码实际上没保护本地回执。强迫密码只增加漏斗摩擦。
- 主密码页保留“不落盘、忘记无法找回”，并在此时提供“导出加密备份”入口；Touch ID 作为后续选项，不要先强推。
- 默认值：建议 8 GB / 80 万 Class A / 800 万 Class B、warning 80%、hard 90%（可改回 10 GB/100 万/1000 万），给 CF 侧和其他客户端留余量。删除永远允许。
- 空状态统一：拖入、粘贴、导入、Chrome 采集、连接 R2；两处空状态不要用不同文案。

### 7.2 信息架构

- **本地空间 = 资产库；R2 = 云端发布目标。** 侧栏先本地空间再 R2；用“上传/发布/云端记录”替代“关联/同步”。在检查器常驻一句：“这是本地→云端的发布记录，不是同步；云端变化不会写回本机。”
- 上传回执 → 叫“云端记录/发布记录”；每次上传是独立 publication，不覆盖旧的 ETag；状态：仅本地 / 已发布 / 远端可用 / 远端已变化 / 远端缺失 / 暂未验证 / 关联异常。
- 复制链接前显示：永久公开 / 临时签名 / 未验证；缺失时提供“重新上传”“找回对象”；不要悄悄复制一个 404 的链接。
- **概览 = 工作台**：继续整理（最近本地空间/目录）、待处理（待验证/配额预警/绑定异常）、快捷上传目标与扩展状态、最近发布（可复制链接/Markdown）、最近操作。保留 4 个 KPI 与“添加连接”；把存储趋势/分布/API Top 5 收敛为可跳转的小卡片，或移到用量/操作记录。
- **R2 用量 = FinOps**：计费周期、三项额度、来源徽标、可见的“额度与 Analytics 设置”、周期均值/当前存储、图表；账号详情可折叠。去掉重复的 30 天趋势（或只保留一张）。
- **操作记录** = 完整日志/过滤/失败重试；Overview 不重复整张列表。
- 图表百分比：基数 < 10 MB 时展示绝对增量（如 `+153 MB`），不要 `+6429.5%`。
- `30d · 18:21` 改为 `最近 30 天 · 更新于 18:21`（并显示日期），不要用无上下文的时长+时间。

### 7.3 导航与搜索

- ⌘K 短期改名为“快速跳转”；中期加入本地空间、最近位置、具体动作（锁定、新建文件夹、连接 R2、上传目标）和文件搜索。搜索框必须显示范围（当前文件夹/整桶/本地空间/全部）。
- 页面搜索保持“当前文件夹/整桶” scope；把本地状态筛选从排序菜单移出，做成可见的“全部/仅本地/已上传/有变化”+ 数量；排序菜单只排序。
- 增加前进/后退：⌘[ / ⌘]、触控板双指；R2 与本地各自维护访问栈；切空间清选择但保留视图/排序偏好。
- 本地空间恢复上次位置/子路径；目前 `location.ts` 只保存 R2，本地空间完全不恢复。
- R2 表格视图：恢复 `ObjectsTable`；表头排序（名称/大小/修改时间/类型），文件夹优先；视图/排序持久化；大桶标注“已加载项排序”，或提供“加载全部后排序”（显示请求量/配额）。本地已有排序/视图组件，可直接对齐。

### 7.4 关键流程

- **上传/发布/复制链接拆开**：普通上传不改剪贴板；`上传并复制链接` 明确是发布动作；`发布处理版` 显示格式/质量/尺寸/去 EXIF 策略；`归档原件` 才允许原件并移入废纸篓；关闭快捷图床不应影响手动上传。
- **提交前预检**：本地批量 20 项/50 MiB 限制在提交前列出超限项，支持“仅处理合规项”；不要等上传后逐项失败。空文件/重复路径/同名冲突同样预检。
- **删除**：本地删除已经“只删本地”；R2 删除强调“只删云端，本地保留、链接会失效”；操作结果统一到结果中心：成功/失败/错误码/复制错误/重试失败项/查看日志。双端删除保持关闭，直到 provider 证明原子条件 DELETE；产品文案不要再暗示“同步删除”。
- **下载**：结果展示最终文件名（冲突 `-1` 后缀）、目录、大小、“已重命名”标记、“在 Finder 中显示/复制路径”；批量失败保留清单，仅重试失败项。
- **扩展配对**：按实现统一三份文档；锁定=暂停（423），解锁恢复；改/恢复主密码、重配、撤销才失效；保存快捷图床设置不影响。扩展弹窗锁定态禁用采集、显示解锁指引；操作能力说明同时列出 targets/folders。
- **扩展隐私**：`use_dynamic_url: true`；按站点禁用采集；`<all_urls>` 的必要性说明；content 脚本模块化；继续保持 loopback 请求只从 service worker 发出。

### 7.5 信任与分发

- 安全说明放应用内（数据流卡）：哪些请求直达 R2/Cloudflare、本地保存什么、哪些明文、备份包含/不包含什么、额度只保护本应用请求。
- 免费额度说明写清“按账单周期、GB-month、Standard only”；不要把“本月”当自然月。
- Gatekeeper：面向公开分发时必须 Developer ID 签名 + notarize + 自动更新；否则至少 Homebrew 或清晰的首次启动指引。当前 ad-hoc 签名是信任首要障碍。

---

## 8. UI 与微动效

### 8.1 现状判断

LinkR2 的动效体系已经比较完整：动效 token、View Transitions、FLIP、Hero 图片过渡、自绘滚动条、reduced-motion 媒体查询、主题切换抑制过渡、AsyncButton 防闪、Dialog 焦点陷阱。**问题不是“缺动效”，而是：**

1. token 使用率低：约 36 处内联 `cubic-bezier(0.22,1,0.36,1)`、100+ 处散落毫秒；`--ease-overshoot`、`--ease-spring`、`--duration-lg` 实际未用；`.view-mode-swap` 与 `.overview-enter` 有 CSS 无调用。
2. reduced-motion 不完整：本地重排 FLIP 没有判断；进度条用 width 无降级；若干手写 `animate-pulse` 无降级；`motion.ts` 的 reduced-motion 是模块加载时快照，系统偏好变化后不更新。
3. 无障碍：R2 tile `outline-none` 无 focus-visible、无 `aria-selected`；TAB 停在大量 tile；本地网格/瀑布流键盘不完整；预览翻页 `tabIndex=-1` 且去焦点环；命令面板缺少 combobox/listbox 语义；仍有原生 `title`。
4. 性能：`main.tsx` 设置了 `data-resizing` 但无对应 CSS；侧栏 220ms 与主区 240ms 不同步；整块 22px blur 与布局动画/FLIP 叠加；网格 FLIP 在循环里读写交错；toast 动 width/height/blur；网格首入最长 240ms 延迟 + 380ms。
5. 视觉一致性：字体 9.5–13.5px 八档；R2 网格 108/20 与本地 116/16 不同；R2 选中黑底与本地品牌蓝不同；marquee 硬编码 #007AFF；kbd 不按 AGENTS；Dialog overlay 与 content 双层 blur；tooltip 800ms；dark 模式去掉 blur 导致玻璃层级变化。

### 8.2 推荐的 token 表（只新增一个）

| 名称 | 值 | 用途 |
| --- | --- | --- |
| `--duration-2xs`（新增） | 110ms | 按下/勾选/选中、菜单与 tooltip 退出 |
| `--duration-xs` | 150ms | hover 颜色、focus ring、快速显隐 |
| `--duration-sm` | 200ms | 菜单/列表/侧栏、小高度变化、toast 退出 |
| `--duration-md` | 280ms | 对话框、视图入场、Hero 开 |
| `--duration-lg` | 420ms | 图表、引导页、页面级入场 |
| `--ease-out` | .2,.8,.2,1 | 进场、常规移动 |
| `--ease-out-strong` | .22,1,.36,1 | 位移/尺寸、WAAPI/FLIP |
| `--ease-in` | .42,0,1,1 | 退出 |
| `--ease-in-out` | .4,0,.2,1 | 循环/状态提示 |
| `--ease-spring` | 现有 linear() | 只用于选中/勾选/Hero，小范围 |

删除未使用变量/规则；所有内联曲线与毫秒改 token；`.view-mode-swap` 要么接线要么删；`.overview-enter` 同。不要新增滚动驱动、blur 过渡、全屏主题 VT、连续脉冲。

### 8.3 场景级微动效

| 场景 | 触发 | 建议参数 | 避免 |
| --- | --- | --- | --- |
| 启动/解锁 | 解锁成功 | gate 退出 180ms ease-in（opacity+scale .985），侧栏/舞台 40/60ms 错峰、300–420ms ease-out-strong、位移 28–32px | 不要按钮弹跳、重复 blur；reduce 只淡入 |
| 侧栏折叠 | 点击 | 侧栏与主区统一 200ms transform/opacity；动画期间关 backdrop blur | 不要 margin-left 整块重排 + FLIP 叠加 |
| 页面/视图切换 | tab、侧栏 | 240ms ease-out，opacity+translateY(4px)；首屏/返回不播 | 不要让子卡二次错峰；key 洪泛 |
| 网格↔列表 | 分段/右键 | 旧 150ms 淡出、新 220ms 淡入；超过 30 项直接切 | 不逐卡 FLIP；大列表 VT 卡顿 |
| 选中/悬浮 | 指针/键盘 | 颜色 120ms；悬浮 translateY(-1px) 140ms；按下 scale(.98) 90ms | 选中是状态，不要 spring/overshoot；不要同时动宽高/阴影 |
| 菜单/对话框 | 打开/关闭 | 开 140ms ease-out（opacity+scale .97→1），关 90ms ease-in；Dialog 220/140ms | 不动 blur/filter；overlay 与 content 只保留一层 blur |
| 拖拽/拖放 | dragenter | 外文件 overlay 120ms opacity+scale .98；目标 120ms ring+scale 1.02 | 不死改 blur；marquee 用 `--brand`；只给拖动项 will-change |
| 上传 | 进度/完成 | 环/条 180ms ease-out；完成勾 120ms scale .85→1；沿用 AsyncButton 400ms 防闪 | 不重排整 tile；reduce 即时 |
| 删除/废纸篓 | 确认后 | 旧快照 120ms 淡出 + 余项 180ms；toast 并行 | 离场 >400ms 阻塞；reduce 直接完成 |
| Toast | 出现/展开 | 进 240ms translateY(±8px)+scale .97，退 140ms；展开固定宽度/FLIP | 不动 blur、不同时动 width/height |
| 命令面板 | ⌘K | 开 180ms opacity+scale .985；行 active 100ms 配色 | 输入不重播列表；scrollIntoView instant；补 combobox 语义 |
| 图片 Hero | 缩略图→预览 | 维持开 240/关 280ms，只 clip-path+transform；离屏 fallback 180ms | 不加 filter/shadow 动画；reduce 120ms fade |
| 主题切换 | 用户切换 | 保持即时 + 220ms 抑制过渡，不新增全屏 VT | 禁 transition-all；图表色走 token |
| 图表 | 加载/刷新 | 折线/面积 420–460ms 淡入，柱 420ms scaleY(0→1)，延迟 min(3i,180)ms；hover 不重播 | 额度条改 transform:scaleX 300ms，不用 width |
| 空/错误 | 出现 | 160ms opacity+translateY(4px)，保留 role=status/alert | 不加 pulse/循环；保留防闪延迟 |

### 8.4 优先修的不是动效，而是：

1. **无障碍**：roving tabindex；aria-selected；focus-visible；键盘方向/Home/End；避免每个网格 tile 都成为 Tab 停靠点；预览翻页可达；命令面板 combobox/listbox；title 改 Tooltip；本地瀑布流可聚焦；`aria-current` 步骤。
2. **reduced-motion**：本地 FLIP、进度条、手写 pulse、toast、图表；`matchMedia` 实时监听；`motion.ts` 不再缓存布尔。
3. **性能**：`data-resizing` 对应 CSS；动画期间关 blur；侧栏/主区同速；网格 FLIP 读写分离；首入延迟上限 120ms、时长 320ms；大列表跳过 VT。
4. **一致性**：字号 14/12.5/11 三档（+显示标题）；数字 tabular-nums；R2/本地网格密度、选中色、marquee、kbd、tooltip 400ms；单层模糊；dark/light 层级显式定义。
5. **i18n**：PromoteDialog/Inspector/Placeholder/Header 的硬编码中文全部接入；英文界面验收。
6. **5 个小改动大提升**：
   - 补 `html[data-resizing]` 去 blur CSS；
   - 本地 FLIP reduced-motion + 进度条 transform + 删手写 pulse；
   - 网格 aria-selected/focus-visible + 本地 tile 键盘；
   - 接线或删除 `.view-mode-swap`，本地三视图 150–220ms 交叉淡入；
   - 侧栏/主区统一 200ms，tile 延迟上限 120ms，tooltip 800→400ms。

---

## 9. 工程与交付

1. **CI 闸门**：新增 `ci.yml`（push/PR）：`npm ci` → typecheck → web test → `cargo test --locked` → `cargo clippy -- -D warnings`（可选）→ extension test + bridge → build；保留 `build-dmg.yml` 手动发版。现在只有手动 workflow，回归容易漏。
2. **发布**：Developer ID 签名、notarize、hardened runtime、Tauri updater；如果暂时不做，Homebrew/清晰指引必须跟进。
3. **错误体系**：后端 `thiserror` + 稳定 `code`；前端按 code 翻译，不再靠中文正则；JSON 错误体包含 `code/message/retryable`；保留 `errorCodeOf` 的兼容期。
4. **模块化**：`api.rs`/`s3.rs`/`vault.rs`/`local_spaces.rs` 拆分；`lib.rs` 的 `pub mod` 收 `pub(crate)`；`i18n.tsx` 拆命名空间；`App.tsx` 的弹窗状态下沉到 Feature Context；扩展 `content.js` 构建拆分。
5. **测试**：
   - 现有 bridge 已有有状态 S3 fixture，继续补 PUT/HEAD/DELETE 版本替换、412、超时、分片分页；
   - 后端路由级 Axum 测试：API 鉴权、CSP 头、Range、后台 HEAD 缓存/配额；
   - 前端：位置历史、下载结果、删除结果、reduced-motion 行为、i18n 无中文残留；
   - 性能基准：1k/10k 目录、500 回执、大视频、并发 20 复制；
   - 手工验收：真实 CF 账号（只读）+ 本地临时 S3；锁/解锁、Touch ID、扩展、Finder 废纸篓恢复。
6. **依赖/供应链**：xlsx 官方 tarball/替换；shiki/fonts 瘦身；AWS SDK 移 devDependencies；定期 `npm audit` 但不要盲修。
7. **代码质量**：`cargo fmt`/`clippy`；TypeScript strict 的已有；对定时器/事件监听做清理；给 `vault`/`local-index` 写并发测试。

---

## 10. 路线图（建议按这个顺序）

### Phase 0：止血（1–3 天）

- [ ] SEC-01：所有敏感 `/api` 加桌面 token；严格 Host/Origin；移除未鉴权 `vault/lock`/`desktop/window`；Touch ID 弹窗限流。
- [ ] SEC-02：Axum 安全头；本地 HTML/SVG 安全预览；对象内容/缩略图不回退全文；全站 CSP。
- [ ] DATA-01：vault 写锁/缓存/唯一临时文件/fsync。
- [ ] QUOTA-01/02：至少把 UI 标注改为“当前计费周期/当前存储（非 GB-month）”；最好直接接订阅周期。
- [ ] 数据目录 0700、activity 0600。
- [ ] 补 `data-resizing` CSS、本地 FLIP reduced-motion、网格 focus-visible（小改动）。

**验收**：本机进程无 token 调 `/api/vault/unlock/biometrics` 被 403；本地 HTML/SVG 不能执行脚本；vault 并发写压力测试无丢失；目录 10k 文件冷/热加载基准；UI 仍通过 typecheck/tests。

### Phase 1：正确性与核心体验（1–2 周）

- [ ] 后台校验缓存/去重/配额；复制按新增字节预留；复制链接前复核远端口。
- [ ] 上传/发布/归档语义拆分；快捷图床开关解耦；提交前预检。
- [ ] 下载结果中心（最终名/Finder/仅重试失败项）；删除结果中心。
- [ ] R2 表格/排序；⌘K 文案与本地空间/状态筛选；本地位置持久化与前进后退。
- [ ] 扩展文档纠错；`use_dynamic_url`；站点黑名单。
- [ ] S3 Client 超时/禁重定向/重签/HEAD 重试/Retry-After cap。
- [ ] 预览/归档流式+Range；批量删除受限并发；multipart 分页。
- [ ] CI PR 闸门；a11y/动效第一批（见 8.4）。
- [ ] 本地优先 onboarding + 主密码延迟（产品/技术拆分，可放 Phase 2 但尽早定方案）。

**验收**：500 回执目录只发可见项 HEAD；严格配额模式下本地浏览不被阻断；复制 500 MB 在余额 100 MB 时被拦；`missing` 状态复制链接会警告/引导；大文件 Range 可拖动；下载冲突显示最终名；扩展锁定/解锁行为与文档一致；CI 在 PR 上跑通。

### Phase 2：存储与数据模型（2–4 周）

- [ ] SQLite 迁移（local-index/activity/ledger/folder order/thumbnails index）；WAL/0600/busy_timeout/迁移脚本/回滚。
- [ ] 备份包纳入 local-index；换机重定位向导；可选 `.linkr2/manifest.json`。
- [ ] 周期/GB-month 模型 + 每日账本；手动账单日。
- [ ] 本地/缩略图/回执敏感字段加密；capture token 加密；zeroize。
- [ ] 大目录虚拟化（按基准结果决定）；索引哈希缓存。
- [ ] 拆分巨石文件、thiserror 错误码、去除 i18n 正则耦合。

**验收**：10 万级索引操作不 O(n) 重写；备份恢复在同/不同路径都能重建或明确提示；改账单日后旧用量可按周期重新聚合；万级目录可交互；错误码旧数据兼容。

### Phase 3：产品完成度与分发（4–8 周）

- [ ] Overview/Usage 信息架构重构（行动工作台 vs FinOps）；成本预估（可选）。
- [ ] 通知/权限/应用锁/Touch ID 体验打磨；首次引导与信任说明。
- [ ] Shiki/字体/xlsx/依赖瘦身；目标安装包 <15 MB。
- [ ] Developer ID 签名/公证/自动更新；Homebrew 或清晰安装说明。
- [ ] 扩展内容脚本模块化、动态 URL、站点策略。
- [ ] 全流程真实账号验收与性能基线；发布说明/迁移说明。

---

## 11. 最后的判断

LinkR2 的基础比同类项目好：单一 Rust 后端、本地加密、短效签名、乐观列表、用量覆盖层、版本化回执、条件删除、无自动同步误导（至少在文档层），以及一套有辨识度的玻璃桌面语言。两份审查都看到了这些，也都指出了真实风险。

**最需要记住的三句话：**

1. **先关本机攻击面，再谈体验。** 未鉴权的 loopback 与同源内容读取是当前最危险的两处。
2. **计费周期不是自然月。** 你的发现是对的；应用必须用订阅周期/GB-month，而不是“本月/当前存储”。
3. **不要再加动效。** 现有体系足够；请先修无障碍、reduced-motion 漏洞、性能与 token 一致性。对本地优先产品，少一次无意义的密码弹窗，比多一个弹簧动画更重要。

---

## 附：参考与复核证据

- 安全/HTTP：`src-tauri/src/api.rs`、`src-tauri/src/api/local.rs`、`src-tauri/src/api/local/deletion.rs`、`src-tauri/src/api/capture.rs`、`src-tauri/src/session.rs`、`src-tauri/capabilities/default.json`
- 存储/配额：`src-tauri/src/vault.rs`、`src-tauri/src/ledger.rs`、`src-tauri/src/usage.rs`、`src-tauri/src/activity.rs`、`src-tauri/src/thumbnails.rs`、`src-tauri/src/usage_overlay.rs`、`src-tauri/src/quota.rs`
- 性能/网络：`src-tauri/src/s3.rs`、`src-tauri/src/archive.rs`、`src-tauri/src/local_spaces.rs`、`src-tauri/src/rate_limit.rs`、`src-tauri/src/cloudflare.rs`
- 前端：`src/App.tsx`、`src/components/AppGate.tsx`、`VaultGate.tsx`、`Onboarding.tsx`、`FileBrowserView.tsx`、`ObjectsGrid.tsx`、`UsageCenter.tsx`、`OverviewPage.tsx`、`LocalSpaceToolbar.tsx`、`CommandPalette.tsx`、`LocalSpaceDeleteDialog.tsx`、`LocalSpacePromoteDialog.tsx`、`useDownloads.ts`、`useLocalSpaceListing.ts`、`location.ts`、`styles.css`
- 扩展：`extension/manifest.json`、`extension/README.md`、`extension/tests/bridge.test.mjs`
- 规格/文档：`docs/PRODUCT.md`、`docs/DEEPSEEK_R2_BUDGET_AND_STORAGE.md`、`README.md`、`README.zh-CN.md`
- 审查原件：`docs/REVIEW.md`、`/Users/dnzzk2/Downloads/LinkR2-review.zh-CN.md`
