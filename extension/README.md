# LinkR2 图片采集（Chrome 插件）

悬停网页图片，点击一次就上传到 LinkR2 已保存的图床目标。也可以右键图片直接采集，不需要打开扫描页或结果页。

## 安装

1. 在 LinkR2 桌面应用中打开「偏好设置 → 快捷图床」，保存默认连接、存储桶和目录。
2. 在该设置页点击 **复制新配对码**。
3. 打开 Chrome 的 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择本目录 `extension/`。
4. 点击工具栏的 LinkR2 图标，粘贴配对码并点击 **连接**。

配对信息保存在浏览器本地，关闭并重新打开浏览器后仍可继续使用。配对成功后，已经打开的普通网页也会自动启用悬停采集按钮。需要时可在桌面端或插件弹窗中主动断开。

## 使用

1. 打开包含图片的普通网页（`http://` 或 `https://`）。
2. 把鼠标移到图片上，右下角会出现「采集」按钮。
3. 点击按钮即可上传；成功后会显示「已上传到 LinkR2」，可以直接点击「复制链接」。
4. 也可以右键图片，选择 **采集图片到 LinkR2**。
5. 点击工具栏图标可以切换已授权的 R2 连接、存储桶和本地灵感文件夹，查看最近采集记录并复制链接。
6. 截图命令可以采集当前标签页或选定区域，视频菜单可以截取当前视频帧。

弹窗只保留连接状态、上传目标、配对入口和最近采集，不展示整页图片列表。最近记录保存在浏览器本地，最多保留 8 条，可在弹窗中清空。

## 权限与安全边界

- **只上传**：配对令牌只对 `/api/capture/status` 和 `/api/capture/image` 两个 POST 接口有效，不能读取存储桶列表、下载对象或修改设置。
- **不接触 R2 密钥**：扩展使用 LinkR2 桌面端生成的临时配对令牌；桌面端登录 Cookie 和 R2 Access Key / Secret 不会暴露给扩展。
- **目标范围**：扩展只能使用桌面端授权返回的 R2 连接、存储桶、本地灵感文件夹和目录，不能读取 R2 密钥或修改桌面设置。用户可在插件弹窗中切换已授权目标。
- **配对管理**：配对令牌保存在浏览器本地，并在 LinkR2 锁定、更换或恢复主密码、重新配对，以及保存快捷图床设置时失效。也可以在桌面端或插件弹窗中断开。
- **只处理悬停图片**：内容脚本只在鼠标移到符合条件的 `<img>` 上时显示采集按钮，不读取页面正文，不把页面内容发送到第三方服务。
- **站点权限**：`<all_urls>` 用于在网页上显示采集按钮，并在用户点击后下载图片原图（包括跨域 CDN）。`scripting` 用于把内容脚本补注入已经打开的标签页。

## 支持与限制

- 支持 PNG、JPEG、WebP、GIF，单张上限 20 MB；后端会校验图片魔数和像素尺寸，不信任网页提供的扩展名。
- 只对至少 96×96 的 `<img>` 图片显示按钮；跳过 SVG、ICO、`data:`、`blob:` 图片和 CSS 背景图。
- 需要登录态、防盗链或已被网页卸载的图片可能下载失败，页面会显示失败提示。
- 没有公开访问域名的存储桶会返回临时预签名链接；弹窗会标记「临时链接」。
- 图片也可以保存到桌面端配置的本地灵感文件夹。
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
  background/service-worker.js  图片下载、上传、右键菜单和最近记录
  content/content.js         网页悬停采集按钮与上传结果提示
  lib/api.js                 配对、下载图片、上传和链接处理
  lib/recent.js              最近采集记录
  popup/                     工具栏弹窗
  assets/                    图标、LinkR2 品牌 SVG 和字标字体
  tests/                     Node 单元测试、本地桥接测试与 Chrome 冒烟测试
```

桌面端对应接口位于 `src-tauri/src/api/capture.rs`，并复用 `quick_upload` 的图片校验、EXIF/尺寸处理、命名模板和链接格式设置。品牌字标使用的 Space Grotesk 字体许可证见 `assets/fonts/OFL.txt`。
