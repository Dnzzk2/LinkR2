# LinkR2 图片采集（Chrome 插件）

把网页图片拖到指定的本地空间或 R2 存储桶。也可以使用 Option / Alt 加右键、图片右键菜单、视频截帧和区域截图。普通悬停不会显示采集按钮。

## 安装

1. 解锁桌面端，添加本地空间或 R2 连接，在「偏好设置 → 快捷图床」启用并保存设置。
2. 在该设置页点击 **复制新配对码**。
3. 打开 Chrome 的 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择本目录 `extension/`。
4. 点击工具栏的 LinkR2 图标，粘贴配对码并点击 **连接**。

配对保存在浏览器本地，关闭后重新打开仍然有效。配对码含有授权令牌，请勿分享。在插件弹窗中断开只会清除浏览器里的配对。要让旧配对码在桌面端失效，请在桌面偏好设置中撤销或重新配对。

## 使用

1. 打开包含图片的普通网页（`http://` 或 `https://`）。
2. 在工具栏弹窗选择本地空间、R2 存储桶和目标目录。关闭 **允许采集** 会暂停当前主机名下的图片、视频和截图采集，移除已打开页面的采集浮层。再次打开即可恢复。子域名单独设置。
3. 拖动图片到顶部的目标位置，或按住 Option（其他平台为 Alt）并右键点击图片。普通右键菜单中也提供 **采集高清图片到 LinkR2**。
4. 上传到 R2 后可在网页提示中复制链接。保存到本地空间会记录来源页地址和标题。
5. 使用工具栏的截图按钮或 Option / Alt + Shift + S 框选截图。在支持的视频播放器中可截取当前帧。

## 权限与安全边界

配对授权绑定首次使用的扩展来源，只允许以下四个 POST 接口。扩展不需要桌面访问码、会话 Cookie 或 R2 密钥。

| 路径 | 用途 |
| --- | --- |
| `/api/capture/status` | 检查配对、锁定状态和默认目标 |
| `/api/capture/targets` | 读取可选连接、桶和本地空间 |
| `/api/capture/folders` | 列出目标下的可选目录 |
| `/api/capture/image` | 将图片保存到所选目标 |

- **锁定与撤销**　桌面锁定时返回 HTTP 423 并暂停采集，解锁后恢复，必要时在弹窗中点击重试。保存快捷图床设置保留配对。更改主密码、恢复保险库、重新配对或在桌面端撤销时，原授权失效，旧配对码会返回 HTTP 401。
- **存储**　配对令牌保存在扩展本地存储，网页内容脚本不能读取。桌面端只持久化令牌摘要。暂停规则只保存完整主机名，在本机生效。
- **站点权限**　Chrome 要求从网页内直接发起截图时具备 `<all_urls>` 或临时的 `activeTab` 授权，后者只在特定浏览器操作后生效。扩展保留 `<all_urls>` 以支持这些截图和跨域原图下载。内容脚本和动态 URL 资源仅用于 HTTP 和 HTTPS 页面。`scripting` 用于在已打开的网页上启用或恢复采集。暂停站点会阻止采集，浏览器分配的扩展权限仍保持不变。

## 支持与限制

- 支持 PNG、JPEG、WebP、GIF，单张上限 20 MiB。后端校验图片格式和像素尺寸。
- 页面会过滤过小的图片，并尝试识别部分 CSS 背景图和高清来源。网页图片下载限 HTTP 和 HTTPS。
- 需要登录态、防盗链或已被网页卸载的图片可能下载失败，页面会显示失败提示。
- 没有公开访问域名的存储桶会返回临时预签名链接；弹窗会标记「临时链接」。
- 图片也可以保存到桌面端配置的本地灵感文件夹。
- 弹窗和网页浮层默认使用 macOS 自带的 SF Pro，简体中文使用苹方。没有 SF Pro 时回退到系统界面字体。等宽文字跟随系统，macOS 上优先使用 SF Mono。同步桌面端字体后也可使用 IBM Plex Mono。字标使用 Instrument Sans。
- 扩展保留了 IBM Plex Sans 和 IBM Plex Sans SC 的常用界面汉字子集。同步桌面端的 IBM Plex Sans 选项后，目录名等超出子集的汉字使用系统字体。
- 上传按用户点击逐张执行；关闭网页不会中断已经发出的单张上传。

## 本地验证

需要 Node.js 20+、Rust/Cargo。浏览器测试需要 Chrome for Testing 或 Chromium。

```bash
# 纯函数与 API 客户端测试
npm run extension:test

# 构建本地 API，然后用假 S3 服务跑完整配对、上传和撤销链路
cargo build --offline --manifest-path src-tauri/Cargo.toml --bin r2lab-api
npm run extension:bridge

# 用临时 Chrome for Testing 实例验证真实插件交互
npx @puppeteer/browsers install chrome@stable --path /tmp/chrome-for-testing
npm run extension:browser
```

桥接测试和浏览器测试都使用临时 Vault、本地假 S3 和本地测试页，不会写入真实的 Cloudflare R2。

## 目录结构

```text
extension/
  manifest.json              Manifest V3 配置
  background/service-worker.js  图片下载、上传、右键菜单和截图处理
  content/content.js         网页采集交互与结果提示
  lib/site-policy.js         站点偏好和暂停状态
  lib/api.js                 配对、下载图片、上传和链接处理
  lib/recent.js              最近采集记录
  popup/                     工具栏弹窗
  assets/                    图标、LinkR2 品牌 SVG、Instrument Sans 字标子集和 IBM Plex 界面字体子集
  tests/                     Node 单元测试、本地桥接测试与 Chrome 冒烟测试
```

桌面端对应接口位于 `src-tauri/src/api/capture.rs`，并复用 `quick_upload` 的图片校验、EXIF/尺寸处理、命名模板和链接格式设置。品牌字标使用的 Instrument Sans 字体许可证见 `assets/fonts/instrument-sans-OFL.txt`，界面与等宽字体 IBM Plex Sans / IBM Plex Sans SC / IBM Plex Mono 的许可证见 `assets/fonts/ibm-plex-OFL.txt`。
