# 托盘快捷上传「上传到」实现与模拟验收

截图来自 `pnpm run dev:web` + 本地 mock API（`Studio R2` / `Personal R2`，桶
`design-review` / `product-shots` / `personal-blog`）。没有连接真实 R2，也没有对真实
对象执行写入或删除。

## 截图

- `tray-upload-to.png`：上传剪贴板旁的「上传到」栏，始终显示桶和目标目录。
- `tray-temp-target.png`：选择「仅本次上传」后的单次目标（蓝点提示）。
- `picker-quick.png`：默认目录、主窗口当前目录、最近使用。
- `picker-browse.png`：逐层浏览、面包屑和文件夹列表。
- `prefs-filename-rule.png`：新配置默认目录为空 + 独立文件名规则。
- `prefs-legacy-template.png`：旧版路径模板保留，且仍优先生效。
- `tray-dark.png` / `picker-dark.png`：深色模式下的排版与对比度。

## 模拟数据结果

1. **临时目标只影响本次上传**：在托盘选择 `design-review/incoming/2026` 并点
   「仅本次上传」，配置写入次数为 0；紧接着的上传记录为
   `override=true, directory=incoming/2026/`。上传成功后目标栏恢复为默认目录；随后
   走无临时目标的上传路径（模拟下一次快捷键），实际落到保存的默认目录
   `design-review/`，配置仍未被修改。
2. **根目录覆盖也生效**：默认目录设为 `incoming/` 时，临时选择根目录，上传记录为
   `override=true, directory=""`，保存的默认目录仍为 `incoming/`。
3. **取消不写入**：依次选择主窗口当前目录、逐层浏览到 `screenshots/` 后取消，
   配置写入 0 次、上传 0 次；托盘仍显示原默认位置。
4. **只有「设为默认」写配置**：点击「设为默认」只发出目标字段
   `connectionId` / `bucket` / `prefix`；文件名规则、旧路径模板和解析选项保持不变。
5. **旧配置兼容**：带 `pathTemplate: "{yyyy}/{mm}/{hash8}.{ext}"` 的配置在偏好设置中
   继续显示旧模板，预览仍为 `2026/11/a1b2c3d4.png`；新配置不自动加年月目录，预览为
   `screenshot.png`，旧配置没有被自动迁移或移动既有文件。
6. **同名不覆盖**：Rust 测试用本地 mock S3 对 HEAD 返回 200（原名称已存在）与 404，
   冲突解析得到 `photo-1.jpg`；同名批内输入与扩展名/目录保留也有测试覆盖。
7. **文件名**：剪贴板文件路径保留可读名称（测试 `readable name.txt`）；剪贴板图片数据
   生成 `shot-xxxxxx.ext` 短名；两者都通过唯一名称循环避让同名。
8. **自动复制链接**：后端仍在每次上传后写入 `clipboard_text`，托盘的拖拽/文件上传仍
   会调用 `navigator.clipboard.writeText`，主窗口与桌面快捷键的默认路径不变。

## 验证命令

- `pnpm run typecheck`
- `pnpm run test:web` — 60 passed
- `pnpm run build`
- `cargo test --locked`（`src-tauri`）— 68 passed
