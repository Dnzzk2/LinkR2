# LinkR2

[English](README.md) · **简体中文**

LinkR2 是一款本地优先的 Cloudflare R2 桌面控制台，基于 **Tauri v2**、**React 19** 和单一嵌入式 Rust 后端（`r2lab-api`）构建。凭据加密保存在本机，本地素材文件夹与云端存储桶可以在同一个应用里协同工作。

**[下载最新 macOS 版本 »](https://github.com/Dnzzk2/LinkR2/releases/latest)** · **[产品说明](docs/PRODUCT.md)** · **[Chrome 扩展](extension/README.md)**

> **macOS 安装说明：** 打开下载的 DMG，将 **LinkR2.app** 拖入 **Applications**。构建使用 ad-hoc 签名且未经过公证，因此 Gatekeeper 首次启动时会显示 **Apple 无法验证** 提示。点击 **完成**，然后前往 **系统设置 → 隐私与安全性 → 仍要打开**，完成验证后再次打开 LinkR2。需要 macOS 12+，仅支持 Apple Silicon。如果系统仍提示应用已损坏，可执行 `xattr -dr com.apple.quarantine /Applications/LinkR2.app`。

## 功能

- **从本地开始**　创建主密码后即可新建或关联文件夹，无需先连接 R2。云端响应慢时仍能恢复上次的本地目录。改名、移动、删除会直接影响磁盘上的文件，取消关联会保留原件。
- **云端关联**　只自动核对可见文件的回执，正常结果缓存 5 分钟。额度不足时暂停核对，本地浏览仍可用。复用链接前会重新核验本地文件与远端版本。
- **浏览与导航**　R2 支持网格和列表，可以按名称、大小、类型或时间排序已加载的项目。按 `⌘K` 跳到最近位置、本地空间、存储桶或执行命令，用 `⌘[` 和 `⌘]` 后退、前进。
- **上传：** 小文件使用预签名 PUT，大文件使用并发分片上传，支持重试、续传、文件夹上传、拖拽导入，以及覆盖 / 跳过 / 自动重命名冲突处理。
- **下载与操作结果**　每批最多 100 个对象，按相对路径流式保存，重名时自动追加序号。操作结果保留本次解锁会话最近 10 批记录，可复制实际路径、在 Finder 中显示近期下载、仅重试失败下载，或再次确认符合条件的云端删除。
- **预览：** 支持图片、视频、音频、PDF、Markdown、CSV/TSV、XLSX、JSON、代码、DOCX、HTML 和 ZIP；文本/代码文件支持内联编辑与保存。
- **搜索：** 快速前缀搜索，以及明确触发、可取消的整桶扫描；扫描前会显示 Class A 成本。
- **元数据编辑：** 直接编辑 `Cache-Control`、`Content-Type`、`Content-Disposition`、`Content-Encoding` 和自定义 `x-amz-meta-*` 响应头。
- **存储桶管理：** 创建/删除存储桶、本地别名、公开访问（`r2.dev` 与带 DNS 冲突检测的自定义域名）、CORS 策略、生命周期规则预设，以及未完成分片上传清理。
- **用量与额度**　通过 Cloudflare Analytics 或本地扫描和每日账本，按账号跟踪存储、Class A 和 Class B 用量。可分别设置上传、复制、下载和列举策略。额度规则保留删除操作，上传始终使用所选账号。
- **快捷上传：** 通过全局快捷键（默认 `⌘⇧U`）或菜单栏托盘上传剪贴板图片和复制的文件，可选去除 EXIF、调整尺寸、转码为 WebP/JPEG、自定义路径模板，并自动复制 Markdown / URL / HTML 链接。
- **Chrome 扩展**　拖动图片到目标、按住 Option 或 Alt 右键采集，或使用图片右键菜单。支持按站点暂停采集。详情见 [extension/README.md](extension/README.md)。
- **保险库与安全：** 使用 `scrypt`（`N=32768, r=8, p=1`）+ `AES-256-GCM` 的本地保险库，支持 Touch ID 解锁、加密备份/恢复、加密缩略图缓存、仅回环地址 API 和带签名的会话 Cookie。

## v0.1.1 文件操作说明

- 本地删除只将所选项目移入 macOS 废纸篓。桶内删除只影响选定的云端对象，相关公开链接可能失效。暂未证实存储服务能按版本原子删除，因此关闭自动关联删除、云端移动及重命名。需要换路径时，请先复制，核对目标后再单独选择源对象删除。
- 桶内删除前会核对 ETag，并发送一次带版本条件的删除请求。服务端可能忽略条件，请避免其他客户端同时写入。部分成功或结果未知时，展开详情并刷新存储桶，只处理仍需操作的项目。
- 旧回执缺少可信的上传基准，刷新无法补齐。请在检查器选择“在存储桶中查看”。归档上传原件，核对云端 ETag、保存回执并复核本地文件后才移入废纸篓。ETag 一致无法证明远端字节与原件完全相同。
- 文件恢复或应用重启后须重新确认。对时间戳仅精确到秒的文件，LinkR2 还会核对内容。如果此类文件超过 50 MiB 或无法校验，应用会保留文件。
- 参见 [v0.1.1 验收和回退说明](docs/v0.1.1-release.zh-CN.md)。

## 界面

| 概览 | R2 用量 |
| --- | --- |
| ![概览](docs/overview.png) | ![R2 用量](docs/usage.png) |

| 操作记录 | 本地空间 |
| --- | --- |
| ![操作记录](docs/activity.png) | ![本地空间](docs/local-spaces.png) |

| 存储桶浏览器 | 保险库解锁 |
| --- | --- |
| ![存储桶浏览器](docs/files.png) | ![保险库解锁](docs/login.png) |

## 数据刷新

- 目录列表按连接/存储桶/前缀缓存 30 秒，搜索缓存 60 秒，服务端的概览、指标和用量快照缓存 5 分钟。Cloudflare 尚未完成聚合的当前小时不会用于存储量或对象数统计。
- 成功的写操作会让依赖的快照失效；能就地更新的列表会直接修补当前列表。
- 本地用量叠加层会把应用发起的存储/对象增量应用到缓存数据上，直到 Cloudflare Analytics 追上。
- 存储桶/连接变更、保险库解锁/恢复和锁定会清空概览、指标和用量快照；正在进行的上传预留会保留。
- 进入或重新加载工作区以及窗口重新获得焦点时会重新校验外部变化（60 秒节流）。概览页的后台刷新会静默更新数据；只有手动点击 **刷新** 才重播刷新动画。

## 存储与计费

- 手动上传保留文件名和原始字节，同名时追加序号。发布 WebP 支持 3200 万像素以内的 JPEG 和 PNG，最大宽度 1920 像素，使用无损编码并移除 EXIF 和 GPS 信息。归档核对云端版本和本地内容后才将原件移入废纸篓。每次最多 20 项，单个文件上限 50 MiB。关闭快捷图床仍可使用上述手动操作。
- **同步账期**　Cloudflare API Token 模板已预选 [Account → Billing → Read](https://developers.cloudflare.com/billing/understand/billing-permissions/)。已有 Token 需在 Cloudflare 补充该权限，或新建后在「用量与额度」中保存，再点「同步」。S3 密钥无需更改。
- **账单日**　优先读取 R2 订阅、R2 计费用量中的账期或账号的月度账单日。若每月 18 日续期，界面显示「12 月 18 日 → 1 月 18 日」，续期时刻起计入下一期。自动获取失败时使用手动填写的账单日（UTC）。未填写则显示「账期待确认」，保留当前存储，暂停展示周期累计。
- 当前存储与估算 GB-month 分开显示。每日峰值可能缺少样本，免费层仅适用于 Standard 存储，实际费用请在 Cloudflare 核对。
- 新账号默认额度为 8 GB、80 万次 Class A、800 万次 Class B。达到 80% 时警告，达到 90% 时阻止受保护操作。复制会预留预计新增字节，对象下载和回执核对会计入每次请求和重试。其他客户端仍可能产生费用。
- 请单独备份素材和 `local-index.json` 并妥善保管。保险库导出不含本地文件、采集来源、上传回执、自定义排序或扩展配对。

## 架构

```text
React UI ── /api + 运行访问码 + 会话 ──> r2lab-api（Rust / Axum）
                                             ├──> Cloudflare API 与 Analytics
                                             ├──> R2：预签名上传与流式读取
                                             └──> 本地文件夹：流式反向下载
```

- 单一后端，没有 Node 附属进程。Tauri 桌面壳和开发服务器使用同一个 Axum API。
- 直传 URL 绑定 `Content-Length`。私有媒体使用与当前会话绑定的短期本地预览地址，支持分段读取。
- 云端到本地的下载由 Rust 后端流式写入选定文件夹，不会把整个文件缓存在内存中。
- 本地索引、操作记录和每日账本默认与保险库在同一目录。开发时可通过 `VAULT_PATH` 指定独立保险库。未指定时，优先复用工作目录或上级目录中已有的 `.data/vault.json`，然后检查 macOS 的 `~/Library/Application Support/LinkR2` 及旧版 `r2-lab-desktop` 目录。
- macOS 安装版的加密缩略图保存在 `~/Library/Caches/LinkR2/thumbnails`。指定 `THUMB_CACHE_DIR` 后会使用其下的 `linkr2-thumbnails` 子目录，父目录中的旧缓存保持原样。

```text
src/                React + TypeScript 前端
src-tauri/src/      Rust 后端（保险库、S3/SigV4、用量、本地空间、下载）
extension/          Manifest V3 Chrome 图片采集扩展
scripts/            本地 SeaweedFS 启动与 macOS 打包
docs/               产品说明、设计记录、截图
```

## 开发

环境要求：**Node.js 20.19+ / 22.12+** 和 **Rust（Cargo）**。构建桌面应用及其 macOS 原生功能需要 macOS。

```bash
npm install
npm run dev          # UI 运行在 127.0.0.1:5173，API 运行在 127.0.0.1:8788
npm run desktop      # 在桌面壳内启动本地生产构建
npm run desktop:dev  # Tauri 桌面应用热更新
npm run local        # 本地 SeaweedFS S3 模式，无需 Cloudflare 账号
```

配置可以通过仓库根目录的 `.env` 提供（参见 [.env.example](.env.example)）；真实环境变量优先级更高。

Tauri 桌面端自动注入本次运行的访问码。执行 `npm run dev` 或 `npm run local` 后，在浏览器打开 `http://127.0.0.1:5173/`，输入终端显示的访问码。访问码只保留在当前页面内存中，刷新页面后需重新输入。Vite 开发代理要求 8788 端口空闲。

无终端的独立 API 测试可在每次启动 `r2lab-api` 时通过进程环境传入新的 `R2LAB_DESKTOP_TOKEN`，使用 32 个随机字节编码的 64 位十六进制字符串。仅向该进程输出的本机地址发送 `X-LinkR2-Desktop-Token` 请求头。需登录的接口还需携带创建或解锁保险库时返回的会话 Cookie。请勿将访问码放入 URL、日志或浏览器存储。

### 测试

```bash
npm test             # Rust 测试 + 前端单元测试
npm run typecheck    # TypeScript 类型检查
npm run test:web     # 前端单元测试
npm run desktop:test # 仅 Rust 测试
npm run build        # 前端生产构建
```

扩展测试：

```bash
npm run extension:test
cargo build --offline --manifest-path src-tauri/Cargo.toml --bin r2lab-api
npm run extension:bridge
npm run extension:browser # 可选的真实 Chrome 冒烟测试
```

### 打包

```bash
npm run desktop:package   # 在 src-tauri/target/release/bundle/ 下输出 .app 和 .dmg，无法制作磁盘映像时输出 ZIP
```

推送和合并请求会运行 `LinkR2 checks` GitHub Actions 工作流，执行类型检查、Web 与扩展单测、Rust 测试和构建。

### 存储桶 CORS 策略

浏览器/桌面端直传需要存储桶配置允许应用来源并暴露 `ETag`（分片上传完成时需要）的 CORS 策略。可在存储桶的 **CORS** 对话框中应用：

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

## 安全

- 本地 API 校验精确的回环地址和端口，并校验请求来源。敏感 API 要求本次运行的访问码。健康检查公开，采集接口单独授权。
- 保险库使用 `scrypt` 和 `AES-256-GCM` 保护凭据。连接名称、文件夹路径、回执元数据和活动记录可能以明文保存在磁盘上。macOS 下应用自有数据目录权限为 `0700`，状态文件为 `0600`。锁定时清除活动密钥并撤销会话。主密码无法找回。
- R2 请求由后端签名，已保存的密钥由后端保管。私有媒体预览地址仅授权指定资源，并要求携带当前会话 Cookie。
- HTML 预览不会被执行或嵌入 frame，Markdown 预览会经过清理和过滤。
- 锁定时暂停采集并返回 HTTP 423，解锁后自动恢复，保存快捷图床设置保留配对。重新配对、撤销、更改主密码或恢复保险库会让旧配对失效。扩展只能使用 `/api/capture/status`、`/api/capture/targets`、`/api/capture/folders`、`/api/capture/image` 四个 POST 接口。
- `.env`、`.data/`、`.backup/` 和 `.local-s3/` 已加入 gitignore。

## 文档

- [产品说明](docs/PRODUCT.md)
- [12 月评审优化进度与验证记录](docs/REVIEW-2026-12-25-PROGRESS.md)
- [Chrome 扩展](extension/README.md)
- [第三方声明](THIRD_PARTY_NOTICES.md)
- [快捷上传目标说明](docs/quick-upload-destination/README.md)

## 许可证

项目使用 [MIT](LICENSE) 许可证。内置字体单独许可见 [public/fonts](public/fonts/)，第三方组件列在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
