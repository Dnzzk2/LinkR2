import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { setDateLocale, setErrorTranslator } from "./format";

export type Locale = "zh" | "en";

const STORAGE_KEY = "linkr2:locale";

const EN: Record<string, string> = {
  "总大小": "Total size",
  "批量复制链接": "Copy links",
  "上传并批量复制链接": "Upload and copy links",
  "新建子文件夹": "New subfolder",
  "新名称": "New name",
  "显示名称（不修改磁盘目录名）": "Display name (keeps the folder name on disk)",
  "文件详情检查器": "File inspector",
  "收起详情栏": "Close inspector",
  "未选中文件": "No file selected",
  "选择文件查看详情，双击或按空格键预览。": "Select a file for details. Double-click or press Space to preview it.",
  "批量分享": "Share selected files",
  "删除云端对象": "Delete cloud objects",
  "移动 {count} 个本地项目": "Move {count} local items",
  "移动到本地文件夹": "Move to a local folder",
  "移动到此处": "Move here",
  "仅在本地空间「{name}」内移动，R2 对象保持不变。": "Move within “{name}” on this device. R2 objects stay in place.",
  "{name}（根目录）": "{name} (root)",
  "松手即可保存到「{name}」": "Drop to save in “{name}”",
  "文件只保存在本地，上传由你决定。": "Files stay on this device until you upload them.",
  "已创建本地副本「{name}」": "Created local copy “{name}”",
  "已导入 1 个文件到「{name}」": "Imported 1 file into “{name}”",
  "已导入 {count} 个文件到「{name}」": "Imported {count} files into “{name}”",
  "已移动 1 项到「{name}」": "Moved 1 item to “{name}”",
  "已移动 {count} 项到「{name}」": "Moved {count} items to “{name}”",
  "已移至「{name}」之前，共 {count} 项": "Moved before “{name}” ({count})",
  "已移至「{name}」之后，共 {count} 项": "Moved after “{name}” ({count})",
  "已切换为手动排序并保存顺序": "Switched to manual sorting and saved the order",
  "无法确认下载连接，请刷新后重试。": "Could not verify the download connection. Refresh and try again.",
  "原图超过缩略图大小上限。": "The source image exceeds the thumbnail size limit.",
  "图片格式不支持或超过 3200 万像素缩略图上限。": "Unsupported image format or image over the 32-megapixel thumbnail limit.",
  "文件已变化，请刷新后重试。": "The file changed. Refresh and try again.",
  "无法生成此文件的缩略图。": "Could not generate a thumbnail for this file.",
  "选择要关联的本地文件夹": "Choose a folder to link",
  "选择存放灵感文件夹的目录": "Choose a location for the new folder",
  "请输入灵感文件夹名称。": "Enter a folder name.",
  "请先选择一个本地文件夹。": "Choose a local folder first.",
  "关联本地文件夹": "Link a local folder",
  "创建并打开": "Create and open",
  "关联并打开": "Link and open",
  "文件夹名称": "Folder name",
  "例如：UI 灵感、配色参考、动效": "e.g. UI inspiration, color palettes, motion",
  "保存位置": "Location",
  "更改位置…": "Change location…",
  "将在这里新建一个本地文件夹，可在 Finder 中打开。文件不会自动上传。": "This creates a local folder you can open in Finder. Files stay local until you upload them.",
  "本地目录路径": "Local folder path",
  "选择文件夹…": "Choose folder…",
  "显示名称（可选）": "Display name (optional)",
  "默认使用文件夹原名": "Use the folder's name",
  "关联后，移动、重命名和删除会直接作用于磁盘文件。关联不会自动上传，取消关联会保留文件。": "Moving, renaming or deleting files changes them on disk. Linking does not upload files. Unlinking keeps them in place.",
  "已打开本地文件夹「{name}」": "Opened local folder “{name}”",
  "主密码用于解锁工作区和保护连接凭据。设置后即可整理本地文件，无需 R2 账号。": "Your master password unlocks this workspace and protects connection credentials. You can organize local files without an R2 account.",
  "主密码不会保存，遗忘后无法找回。": "Your master password is never stored and cannot be recovered.",
  "从本地文件夹开始，或连接 R2 管理云端文件。之后随时可以添加连接。": "Start with a local folder or connect R2 to manage cloud files. You can add connections at any time.",
  "整理本地素材": "Organize local files",
  "新建或关联文件夹，直接预览和筛选文件。关联不会自动上传。": "Create or link a folder to preview and filter files. Linking keeps files on your device.",
  "按需发布到 R2": "Publish to R2 when ready",
  "选择要上传的文件，可保留原件或发布 WebP。云端更改不会自动写回本地。": "Choose originals or WebP copies. Changes in R2 never sync back automatically.",
  "凭据保护": "Protect your credentials",
  "连接凭据在本机加密。本地文件、采集来源和上传记录不受主密码加密保护。": "Credentials are encrypted on this device. Local files, capture sources and upload records are outside the encrypted vault.",
  "从本地开始": "Start locally",
  "备份包含加密的连接凭据和配置。连接名称、本地文件夹路径等信息为明文，请妥善保管。": "The backup contains encrypted credentials and settings. Connection names and local folder paths are plain text. Keep the file private.",
  "不含本地文件、采集来源、上传记录、自定义排序或扩展配对。请另行备份素材和本地索引。": "Local files, capture sources, upload records, custom sorting and extension pairing are excluded. Back up your files and local index separately.",
  "云端更改不会自动写回本地。删除云端副本请前往存储桶。": "Cloud changes never sync back automatically. Open the bucket to delete a cloud copy.",
  "本地索引来自新版 LinkR2，已保留原文件。": "The local index requires a newer version of LinkR2. The original has been preserved.",
  "本地索引损坏，已保留原文件。": "The local index is damaged. The original has been preserved.",
  "复制公网链接": "Copy public link",
  "已复制公网链接": "Public link copied",
  "生成分享链接": "Create share link",
  "对象 Key": "Object key",
  "关联本地来源": "Local sources",
  "元数据与响应头": "Metadata and headers",
  "删除元数据": "Remove metadata",
  "查看结果": "View results",
  "操作结果": "Operation results",
  "最近操作结果": "Recent results",
  "已下载 {name}": "Downloaded {name}",
  "请核对目标文件夹。": "Check the destination folder.",
  "下载结果未确认": "Download unconfirmed",
  "已重命名": "Renamed",
  "{count} 项完成": "{count} completed",
  "{count} 项待核对": "{count} unconfirmed",
  "仅看异常": "Issues only",
  "显示全部项目": "Show all items",
  "已复制错误信息": "Error details copied",
  "结果未确认，请核对目标位置后再操作。": "Check the destination before repeating any unconfirmed operation.",
  "原对象 {key}": "Original object · {key}",
  "仅重试 {count} 个失败项": "Retry failed downloads ({count})",
  "重新确认删除 {count} 项": "Review deletion ({count})",
  "请返回原连接和文件夹，核对后重试。": "Return to the original connection and folder to review and retry.",
  "云端删除": "Cloud deletion",
  "移入废纸篓": "Move to Trash",
  "定位已过期，请复制文件路径。": "The Finder link has expired. Copy the file path instead.",
  "文件已移动或更改，请核对路径。": "The file was moved or changed. Check its path.",
  "未收到完整文件，已停止下载。": "The download stopped because the file was incomplete.",
  "ZIP 打包总量必须小于 4 GiB，请分批下载。": "ZIP archives must be under 4 GiB. Download in smaller batches.",
  "无法创建 ZIP，请检查临时磁盘空间。": "Cannot create the ZIP. Check available disk space.",
  "ZIP 打包中断，请重试。": "ZIP creation was interrupted. Try again.",
  "未收到完整文件，已停止打包。": "Stopped creating the ZIP because a file was incomplete.",
  "仅对已加载项排序": "Sort loaded items only",
  "已加载 {count} 项，仅对已加载项排序": "{count} items loaded · Sorting applies to loaded items only",
  "筛选当前文件夹…": "Filter this folder…",
  "筛选当前文件夹或搜索整桶": "Filter this folder or search the bucket",
  "后退": "Back",
  "前进": "Forward",
  "最近位置": "Recent locations",
  "快速跳转": "Quick jump",
  "无法访问原文件夹，已返回空间根目录。": "The folder is unavailable. Returned to the space root.",
  "已上传 {count} 项": "Uploaded {count}",
  "{count} 项原件已移入废纸篓": "Moved {count} originals to Trash",
  "已复制 {count} 条链接": "Copied {count} links",
  "未能写入剪贴板": "Could not copy to clipboard",
  "{count} 项失败": "{count} failed",
  "{count} 项需检查": "{count} to review",
  "另有 {count} 项需检查": "{count} more to review",
  "处理版": "Processed",
  "上传原件": "Upload original",
  "归档原件": "Archive original",
  "发布 WebP": "Publish WebP",
  "归档并移入废纸篓": "Archive and move to Trash",
  "获取云端链接": "Get cloud links",
  "上传方式": "Upload method",
  "每次最多 {count} 项，单个文件 ≤ 50 MiB": "Up to {count} files, 50 MiB each",
  "将上传 {count} 项原件并复制链接。原件可能含有 EXIF 和 GPS 信息，本地文件会保留。": "Upload {count} originals and copy links. Originals may include EXIF and GPS data. Local files stay here.",
  "另有 {count} 项已有上传记录。将逐项核对本地和云端版本，只复制核对成功的链接。": "For {count} previous uploads, only links with matching local and cloud versions will be copied.",
  "上传含元数据的原件。云端版本和本地内容核对成功后，原件将移入废纸篓。": "Upload originals with metadata. Move each original to Trash only after verifying both the cloud version and the local content.",
  "仅限 PNG 和 JPEG，最多 3200 万像素。宽度缩至 1920 像素以内，不放大。无损 WebP 编码，移除 EXIF 和 GPS 信息，保留本地原件。": "PNG and JPEG up to 32 MP. Resize to at most 1920 px wide without upscaling. Encode as lossless WebP, remove EXIF and GPS data, and keep originals on this Mac.",
  "保留原始内容和本地文件，包括可能存在的 EXIF 和 GPS 信息。同名文件会自动重命名。": "Upload unchanged, including any EXIF and GPS data. Keep local files and automatically rename duplicates.",
  "文件已变更，请刷新后重新选择。": "This file changed. Refresh and select it again.",
  "处理版仅支持可解码的 PNG 和 JPEG 图片。": "Only decodable PNG and JPEG images can be published as WebP.",
  "文件超过 50 MiB 上限。": "File exceeds the 50 MiB limit.",
  "单次请选择 1 到 20 个本地文件。": "Select 1 to 20 local files at a time.",
  "请先选择目标连接与存储桶。": "Select a connection and bucket first.",
  "请选择目标连接与存储桶。": "Select a connection and bucket.",
  "无法确认本地文件版本。": "Cannot verify the local file version.",
  "无法确认云端版本，已保留本地原图。": "Could not verify the cloud version. The original was kept.",
  "保存回执失败，请检查本地文件。": "Could not save the upload receipt. Check the local file.",
  "没有可用的存储桶。": "No buckets available.",
  "公开访问域名为 {domain}": "Public access via {domain}",
  "未配置公网域名。生成的签名链接有效期为 1 小时。": "No public domain configured. Signed links expire after 1 hour.",
  "留空上传到根目录": "Leave blank to upload to the root folder",
  "图片尺寸无效或超过 3200 万像素。": "Invalid image dimensions or more than 32 megapixels.",
  "WebP 编码失败，未上传原件。": "WebP encoding failed. The original was not uploaded.",
  "图片处理失败，未上传原件。": "Image processing failed. The original was not uploaded.",
  "处理后文件为空或超过 50 MiB 上限。": "The processed file is empty or exceeds 50 MiB.",
  "文件正在修改，请稍后重试。": "The file is changing. Try again later.",
  "只能上传普通文件。": "Only regular files can be uploaded.",
  "发布处理版必须保留本地原件，不能复用旧链接。": "Publishing a processed copy requires keeping the original and creating a new link.",
  "归档必须上传原始文件，不能复用已有链接。": "Archiving requires a new upload of the original.",
  "归档前请刷新目录并重新选择原件。": "Refresh the folder and select the originals again before archiving.",
  "读取文件失败。": "Could not read the file.",
  "{path} · {reason}": "{path} · {reason}",
  "加载本地素材…": "Loading local files…",
  "创建副本": "Duplicate",
  "打开来源网页": "Open source page",
  "上传 / 归档到 R2 桶…": "Upload or archive to R2…",
  "上传并获取云端链接…": "Upload and get a cloud link…",
  "将 {count} 项移到废纸篓": "Move {count} items to Trash",
  "上传 {count} 项到 R2 桶…": "Upload {count} items to R2…",
  "获取 {count} 项云端链接…": "Get {count} cloud links…",
  "复制 {count} 条云端链接": "Copy {count} cloud links",
  "采集来源": "Source",
  "本地路径": "Local path",
  "体积": "Size",
  "分辨率": "Resolution",
  "副本": "Duplicate",
  "访达": "Finder",
  "传到桶": "Upload",
  "大图预览": "Full preview",
  "按{field}": "By {field}",
  "手动排序（拖拽）": "Manual order (drag)",
  "排序": "Sort",
  "瀑布流": "Gallery",
  "列表视图": "List",
  "图标网格": "Icon grid",
  "视图": "View",
  "导入文件…": "Import files…",
  "导入文件": "Import files",
  "点击复制云端链接。": "Click to copy the cloud link.",
  "拖入文件、按 ⌘V 粘贴，或用浏览器插件 Option+右键采集到此本地目录。": "Drop files here, paste with ⌘V, or Option-right-click in the browser extension to save to this folder.",
  "换个关键词或重置筛选范围试试。": "Try another keyword or clear the filters.",
  "这里还是空的": "This folder is empty",
  "没有匹配的项目": "No matching items",
  "文件夹可能已在 Finder 中被移动或删除，你可以从侧边栏右键取消关联。": "The folder may have moved or been deleted. Right-click its name in the sidebar to unlink it.",
  "本地文件夹路径不存在": "Local folder not found",
  "展开详情栏 (⌘I)": "Show inspector (⌘I)",
  "收起详情栏 (⌘I)": "Hide inspector (⌘I)",
  "切换详情栏": "Toggle inspector",
  "在访达中打开": "Open in Finder",
  "在 Finder 中打开当前文件夹": "Open this folder in Finder",
  "音频": "Audio",
  "视频": "Video",
  "文本": "Text",
  "长图": "Tall image",
  "图片": "Image",
  "类型": "Type",
  "部分数据": "Partial",
  "全选当前文件": "Select all files",
  "素材状态": "Asset status",
  "重命名文件夹": "Rename folder",
  "重命名文件": "Rename file",
  "上传并复制链接": "Upload and copy link",
  "上传到 R2 桶": "Upload to an R2 bucket",
  "移动到文件夹…": "Move to folder…",
  "创建本地副本": "Duplicate locally",
  "在 Finder 中显示": "Show in Finder",
  "文件已变更，请刷新后再复制。": "This file changed. Refresh before copying.",
  "本地文件已修改或记录失效，请刷新后重新选择上传。": "The file changed or its receipt expired. Refresh and upload it again.",
  "未找到匹配的上传记录，请刷新后重试。": "No matching upload receipt. Refresh and try again.",
  "上传记录已变化，请刷新后再复制。": "The upload receipt changed. Refresh before copying.",
  "旧记录缺少版本信息，请重新上传后复制链接。": "This older receipt has no version information. Upload again before copying the link.",
  "云端对象已不存在，请重新上传后复制链接。": "The cloud object no longer exists. Upload again before copying the link.",
  "额度保护已暂停校验，请检查账号额度后重试。": "Checks paused. Review the account limits and try again.",
  "无法确认云端版本，请检查连接后重试。": "Cannot verify the cloud version. Check your connection and try again.",
  "云端版本已变化，请检查对象后重新上传。": "The cloud object changed. Check it before uploading again.",
  "无法生成链接，请检查原连接。": "Cannot generate the link. Check the original connection.",
  "上传期间本地文件已变更，未移除文件或关联旧版本。": "The local file changed during upload. It was kept and no older version was linked.",
  "额度保护已暂停校验": "Checks paused by quota policy",
  "正在核对本地文件版本…": "Checking local file version…",
  "一次最多校验 32 个文件。": "Check up to 32 files at a time.",
  "账期": "Billing period",
  "剩 1 天": "1 day left",
  "剩 {days} 天": "{days} days left",
  "账期已结束，请同步": "Period ended. Sync to refresh.",
  "R2 订阅": "R2 subscription",
  "R2 账单": "R2 billing",
  "账号账单日": "Account cycle",
  "手动账单日": "Manual cycle",
  "上次同步": "Last synced",
  "账期待确认": "Billing period unconfirmed",
  "账期设置": "Billing settings",
  "按 Cloudflare 账号的订阅账单日逐月推算。": "Calculated monthly from the account’s Cloudflare billing anchor.",
  "请填写备用账单日或同步具有 Billing Read 权限的 Token。": "Set a fallback billing day or sync with a token that has Billing Read.",
  "账期待确认，请同步 Cloudflare 账期或填写账单日。": "Billing period unknown. Sync with Cloudflare or set the billing day.",
  "累计约 {amount}": "Est. {amount} to date",
  "下次续期": "Next renewal",
  "没有可用的 Cloudflare API Token。": "No Cloudflare API token is available.",
  "Cloudflare 拒绝了账期查询，请检查该账号的 Billing Read 权限。": "Cloudflare denied access. Check Billing Read for this account.",
  "订阅查询超时，请重新同步。": "The subscription lookup timed out. Sync again.",
  "暂时无法读取 Cloudflare 订阅，请重新同步。": "Cloudflare subscriptions are unavailable. Sync again.",
  "该账号返回的订阅中未找到 R2。": "No R2 subscription was identified for this account.",
  "R2 订阅未提供有效的当前账期。": "The R2 subscription has no valid current period.",
  "该账号有多个不同的 R2 账期，无法确定当前账期。": "This account returned conflicting R2 billing periods.",
  "账期读取被拒绝": "Billing access denied",
  "账期同步超时": "Billing sync timed out",
  "暂时无法同步账期": "Billing sync unavailable",
  "未找到 R2 订阅": "No R2 subscription found",
  "未获取到当前账期": "Current period unavailable",
  "账期信息冲突": "Conflicting billing periods",
  "配置 Billing Read": "Set up Billing Read",
  "填写账单日": "Set billing day",
  "或": "or",
  "同步": "Sync",
  "撤销清除": "Undo removal",
  "请为现有 Token 添加 Account → Billing → Read，或创建新 Token。": "Add Account → Billing → Read to the saved token or create a new token.",
  "暂无存储样本": "No storage samples",
  "周期累计估算": "Estimated usage to date",
  "已采样 1 天": "1 day sampled",
  "已采样 {days} 天": "{days} days sampled",
  "旧账本只有整月总数，跨账期的操作数可能偏高。": "Older monthly totals may overcount operations across billing periods.",
  "Analytics 已达查询上限，数据可能不全。": "Analytics reached its query limit. Data may be incomplete.",
  "全部账号": "All accounts",
  "各账号当前账期": "Each account’s current period",
  "已计入 {count}/{total} 个账号": "{count}/{total} accounts included",
  "选择账号查看用量趋势": "Select an account to view trends",
  "进度条显示应用限额的使用比例。": "Meters show usage against app limits.",
  "本周期": "This period",
  "本周期 Class A": "Class A this period",
  "本周期 Class B": "Class B this period",
  "周期估算 {amount}": "Estimated {amount}",
  "达到应用限额的 {percent}% 时预警。存储保护取当前用量和周期累计估算中较高的比例。": "Warnings start at {percent}% of app limits. Storage checks use the higher of the current and accrued percentages.",
  "每个账号每个计费周期的 Standard 免费额度为 10 GB-month、100 万 Class A 和 1000 万 Class B。低频访问存储不适用。": "Standard includes 10 GB-month, 1M Class A and 10M Class B operations per account per billing period. Infrequent Access is excluded.",
  "每个桶每天采样到的最高存储量相加，再除以 30。未采样的天数不补零，未区分存储类型。实际费用以 Cloudflare 账单为准。": "The estimate sums observed daily peaks per bucket and divides by 30. It covers sampled days and combines all storage classes. Check Cloudflare for final charges.",
  "账单日应为 1 至 31 的整数。": "Enter a whole day from 1 to 31.",
  "无法读取或更新本地用量账本。": "The local usage ledger could not be read or updated.",
  "Cloudflare Analytics 没有返回存储数据。": "Cloudflare Analytics returned no storage data.",
  "Cloudflare Analytics 没有返回操作数据。": "Cloudflare Analytics returned no operations data.",
  "应用上限为 10 GB 当前存储、100 万 Class A 和 1000 万 Class B。": "App limits allow up to 10 GB of current storage, 1M Class A and 10M Class B operations.",
  "请填写有效的非负额度。": "Enter valid, non-negative limits.",
  "本地账本只记录 LinkR2 观察到的用量，其他客户端及部分失败请求可能未计入。": "Local usage may miss activity from other clients and some failed requests.",
  "账号内共享应用限额。在偏好设置中调整拦截规则。": "App limits apply across the account. Adjust blocking rules in Preferences.",
  "存储上限（GB）": "Storage limit (GB)",
  "备用账单日（UTC）": "Fallback billing day (UTC)",
  "自动获取，或填 1–31": "Automatic or 1–31",
  "仅在无法同步时使用备用账单日，短月取月末。": "The fallback applies if sync fails. Shorter months use the last day.",
  "当前存储上限": "Current storage limit",
  "为其他客户端预留余量。以下限额只保护 LinkR2 发起的请求。": "Leave room for other clients. Limits apply only to requests from LinkR2.",
  "在 R2 用量页设置每个账号的应用限额和账单日。": "Set each account’s limits and billing day in R2 Usage.",
  "新用户默认在应用限额的 90% 时阻止。关闭后在 100% 时阻止。": "New accounts stop at 90% of the app limit by default. Turn this off to stop at 100%.",
  "区间峰值": "Range peak",
  "区间均值": "Range average",
  "连接本机 LinkR2": "Connect to LinkR2 on this device",
  "请粘贴启动 LinkR2 的终端里显示的浏览器访问码。刷新页面后需要重新输入。": "Paste the browser access code from the terminal where you started LinkR2. You’ll need it again if you reload.",
  "浏览器访问码": "Browser access code",
  "访问码不匹配，请使用本次启动时的访问码。": "That code didn’t match. Use the code from the current run.",
  "连接本机服务": "Connect to LinkR2",
  "桌面会话已断开，请重启 LinkR2。": "Desktop session disconnected. Restart LinkR2.",
  "Touch ID 验证正在进行或请求过于频繁，请稍后再试。": "Touch ID is busy or has been requested too often. Try again shortly.",
  "调整瀑布流图片尺寸": "Adjust gallery image size",
  "空文件夹": "Empty folder",
  "匹配 {count} / {total} 项": "{count} of {total} items",
  "取消选择": "Clear selection",
  "移到废纸篓": "Move to Trash",
  "上传到桶": "Upload to bucket",
  "获取链接": "Get link",
  "列表视图（表头排序）": "List (click headers to sort)",
  "瀑布流（图片画廊）": "Gallery",
  "图标网格（文件模式）": "Icon grid",
  "切换视图": "Switch view",
  "导入中": "Importing",
  "刷新目录": "Refresh folder",
  "全部本地项目": "All local items",
  "显示范围": "Show",
  "降序 ↓": "Descending ↓",
  "升序 ↑": "Ascending ↑",
  "拖拽排序": "Drag to reorder",
  "手动排序": "Manual",
  "排序方式": "Sort by",
  "筛选本地文件": "Filter local files",
  "筛选当前目录的文件或来源": "Filter files or sources in this folder",
  "按最近核对结果筛选": "Filter by last check",
  "仅核对当前可见项": "Check visible items only",
  "筛选文件或来源…": "Filter files or sources…",
  "排序：{field}": "Sort by {field}",
  "无法确认文件版本，已保留。": "Could not verify the file version. The file was kept.",
  "此连接不支持按版本删除，已停止操作。": "This connection rejected version-specific deletion. Operation stopped.",
  "云端拒绝删除，请检查连接权限。": "Deletion denied. Check your connection permissions.",
  "存储服务可能忽略版本条件，请避免在其他客户端同时写入。": "This service may ignore version checks. Avoid concurrent writes from other clients.",
  "本地文件已修改或旧版本无法确认，原有云端副本保持不变。": "The local file changed or its previous version could not be verified. Cloud copies stay unchanged.",
  "当前版本尚未上传到 R2。": "This version has not been uploaded to R2.",
  "对应的 R2 连接已不存在。": "The R2 connection no longer exists.",
  "已移除失效云端记录（本机文件不受影响）": "Removed the missing object’s receipt. Local files are unchanged.",
  "临时签名": "Signed link",
  "该对象在原路径已不存在（可能在云端被移动、改名或删除）。": "The object was moved, renamed or deleted at the original path.",
  "仅存本地": "Local only",
  "校验状态": "Refresh status",
  "云端投递记录": "Cloud receipts",
  "将 {count} 项移入废纸篓": "Move {count} items to Trash",
  "仅移除本地": "Move local items to Trash",
  "仅将本地项目移入 macOS 废纸篓，云端副本保持不变。": "Only local items move to Trash. Cloud copies stay intact.",
  "云端副本不受影响 · {count} 条关联": "Cloud copies retained \u00b7 {count} associations",
  "此连接无法确认删除版本，请在存储桶中单独处理。": "This connection cannot guarantee version-specific deletion. Review the object in its bucket.",
  "已移入废纸篓 {count} 项，保留 {kept} 项": "Moved {count} to Trash, kept {kept}",
  "文件已变更，已保留。": "The file changed and was kept.",
  "未移入废纸篓，请刷新核对。": "Could not move to Trash. Refresh to check.",
  "已移入废纸篓": "Moved to Trash",
  "仅删除云端对象，本地文件保持不变。": "Only cloud objects will be deleted. Local files stay intact.",
  "查看完整路径": "Show full paths",
  "云端已修改": "Cloud version changed",
  "暂未验证": "Unverified",
  "云端版本与上传记录不一致。": "The current cloud version differs from the upload receipt.",
  "尚未确认云端版本，请稍后刷新。": "Cloud version unverified. Refresh to check again.",
  "在存储桶中查看": "View in bucket",
  "云端失效": "Missing in cloud",
  "关联异常": "Association error",
  "仅本地": "Local only",
  "本地已修改": "Modified locally",
  "已上传": "Uploaded",
  "路径已失效": "Missing",
  "校验中…": "Checking\u2026",
  "连接不可用": "Connection unavailable",
  "有效": "Verified",
  "移除记录": "Remove receipt",
  "公网外链": "Public link",
  "无法保证源文件版本一致，请使用复制，核对后单独删除源文件。": "The source version cannot be locked. Copy the object, verify the copy and delete the source separately.",
  "已删除 {count} 个，{failed} 个待核对。": "Deleted {count} · To review {failed}",
  "这批结果已过期，请核对目标位置。": "These results have expired. Check the destination.",
  "云端对象已更新，请刷新后重新确认。": "The cloud object changed. Refresh and confirm again.",
  "云端对象已不存在，请刷新。": "Object no longer exists. Refresh the listing.",
  "无法确认当前版本，请刷新后重试。": "Version unverified. Refresh and try again.",
  "缺少版本信息，请刷新后重新确认。": "Missing version. Refresh and confirm again.",
  "暂时无法确认云端结果，请刷新核对。": "Cloud result unknown. Refresh to check.",
  "目录已变化，请刷新。": "Directory changed. Refresh to continue.",
  "当前版本仅保存在本地，尚未建立云端回执。": "This version has no upload receipt.",
  "当前本地版本与上传回执匹配，尚未检测到云端失效。": "This version matches the upload receipt and cloud check.",
  "本地内容已改变，云端回执仍指向旧版本。": "Local changes are newer than the upload receipt.",
  "至少一条云端回执指向的对象在原路径已不存在。": "At least one cloud object is missing from its original path.",
  "云端回执缺少有效关联，或对应连接已不可用。": "The receipt or its connection is unavailable.",
  "欢迎回来": "Welcome back",
  "设置主密码": "Set master password",
  "设置一个主密码，密钥只保存在本地。": "Set a master password. Your key stays on this device.",
  "输入主密码解锁。": "Enter your master password to unlock.",
  "主密码": "Master password",
  "确认主密码": "Confirm password",
  "至少 8 位。": "At least 8 characters.",
  "两次输入不一致。": "Passwords do not match.",
  "请输入主密码。": "Enter your master password.",
  "解锁": "Unlock",
  "主密码只保存在本机": "Your master password never leaves this device",
  "显示主密码": "Show master password",
  "隐藏主密码": "Hide master password",
  "连接": "Connections",
  "R2 云端": "Cloud · R2",
  "本地空间": "Local Spaces",
  "本地优先工作区": "Local-first workspace",
  "从本地文件夹开始": "Start with a local folder",
  "无需配置 R2，即可采集、整理、预览和搜索本地素材。之后也可以随时添加云端连接。":
    "Collect, organize, preview, and search local assets without configuring R2. You can add a cloud connection any time.",
  "复制时重新签发链接": "Issue a fresh link when copying",
  "无法确定历史链接所属的 R2 连接，请在原连接中重新生成。":
    "Could not identify the R2 connection for this historical link. Generate a new link from the original connection.",
  "添加本地灵感文件夹": "Add local inspiration folder",
  "新建灵感文件夹": "New inspiration folder",
  "关联已有文件夹": "Link existing folder",
  "新建或关联文件夹": "Create or link folder",
  "在 Finder 中打开": "Reveal in Finder",
  "修改显示名称": "Rename display name",
  "取消关联（不删文件）": "Unlink (keep files)",
  "本地空间操作 {name}": "Local space actions for {name}",
  "偏好设置": "Preferences",
  "R2 用量": "R2 Usage",
  "用量与监控": "R2 Usage",
  "浅色模式": "Light mode",
  "深色模式": "Dark mode",
  "锁定": "Lock",
  "GitHub 仓库": "GitHub repository",
  "在浏览器中打开项目仓库": "Open the project repository in your browser",
  "文件": "Files",
  "刷新": "Refresh",
  "刷新文件": "Refresh files",
  "菜单": "Menu",
  "浏览文件": "Browse files",
  "搜索": "Search",

  "展开侧边栏": "Expand sidebar",
  "收起侧边栏": "Collapse sidebar",
  "搜索文件": "Search files",
  "先输入搜索词。": "Enter a search term first.",
  "新建文件夹": "New folder",
  "上传": "Upload",
  "上传文件": "Upload files",
  "上传文件夹": "Upload folder",
  "全局": "Global",
  "名称": "Name",
  "创建": "Create",
  "取消": "Cancel",
  "关闭": "Close",
  "保存": "Save",
  "保存中…": "Saving…",
  "删除": "Delete",
  "重命名或移动": "Rename or move",
  "路径": "Path",
  "移动": "Move",
  "复制到": "Copy to",
  "复制": "Copy",
  "删除文件夹": "Delete folder",
  "删除文件": "Delete file",
  "删除连接": "Delete connection",
  "存在同名文件": "Files already exist",
  "扫描整个桶": "Scan entire bucket",
  "对象详情": "Object details",
  "大小": "Size",
  "最后修改": "Last modified",
  "详情": "Details",
  "预览": "Preview",
  "下载": "Download",
  "复制链接": "Copy link",
  "扫描失败": "Scan failed",
  "扫描中…": "Scanning…",
  "扫描完成": "Scan complete",
  "已停止": "Stopped",
  "开始扫描": "Start scan",
  "全部同步": "Sync all",
  "同步中…": "Syncing…",
  "手动指定": "Manual",
  "上传策略": "Upload strategy",
  "设置": "Settings",
  "切换": "Switch",
  "当前使用": "In use",
  "当前": "Current",
  "推荐": "Recommended",
  "正常": "Normal",
  "注意": "Warning",
  "达到上限": "Limit reached",
  "存储": "Storage",
  "账号": "Account",
  "状态": "Status",
  "Class A · 写入": "Class A · writes",
  "Class B · 读取": "Class B · reads",
  "账号名称（本地）": "Account name (local)",
  "额度按账号共享；阻止规则在偏好设置中调整。": "Quota is shared by account; blocking rules live in Preferences.",
  "同步用量": "Sync usage",
  "清除 Token": "Clear token",
  "保存后清除 Token": "Clear token on save",
  "用量与额度": "Usage & quota",
  "账号是 Cloudflare 的计费/额度容器，不是登录邮箱。可以在账号设置里设置本地名称。": "An account is Cloudflare's billing and quota boundary, not a login email. You can give it a local name.",
  "自动重命名": "Auto rename",
  "跳过同名": "Skip duplicates",
  "覆盖": "Overwrite",
};

function initialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    // A restricted WebView can still use the system locale.
  }
  return globalThis.navigator?.language?.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function fill(template: string, vars?: Record<string, string | number>) {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    key in vars ? String(vars[key]) : `{${key}}`,
  );
}

type DynamicMessage = {
  re: RegExp;
  build: (
    match: RegExpMatchArray,
    translate: (key: string) => string,
  ) => [string, Record<string, string | number>];
};

const DYNAMIC_MESSAGES: DynamicMessage[] = [
  {
    re: /^(.+)：(文件已变更，已保留。|文件超过 50 MiB 上限。|处理版仅支持可解码的 PNG 和 JPEG 图片。|图片尺寸无效或超过 3200 万像素。)$/u,
    build: (match, translate) => ["{path} · {reason}", { path: match[1], reason: translate(match[2]) }],
  },
  {
    re: /^这个连接只允许访问桶：(.*)$/,
    build: (match) => ["这个连接只允许访问桶：{bucket}", { bucket: match[1] }],
  },
  {
    re: /^这个连接限定在桶 (.*?)，不能创建新桶。先去掉连接里的 Bucket 限制。$/,
    build: (match) => [
      "这个连接限定在桶 {bucket}，不能创建新桶。先去掉连接里的 Bucket 限制。",
      { bucket: match[1] },
    ],
  },
  {
    re: /^对象 (.*) 没有可读取的内容。$/,
    build: (match) => ["对象 {key} 没有可读取的内容。", { key: match[1] }],
  },
  {
    re: /^分片 (\d+) 的 ETag 不合法。$/,
    build: (match) => ["分片 {partNumber} 的 ETag 不合法。", { partNumber: match[1] }],
  },
  {
    re: /^分片 (\d+) 重复。$/,
    build: (match) => ["分片 {partNumber} 重复。", { partNumber: match[1] }],
  },
  {
    re: /^无法确认当前用量，已按偏好阻止(.+)。$/,
    build: (match, tr) => [
      "无法确认当前用量，已按偏好阻止{action}。",
      { action: tr(match[1]) },
    ],
  },
  {
    re: /^(.+?)已被额度偏好阻止：(.+?) ([\d.]+)% 已达到 (\d+)% 上限。$/,
    build: (match, tr) => [
      "{action}已被额度偏好阻止：{label} {percent}% 已达到 {hard}% 上限。",
      { action: tr(match[1]), label: tr(match[2]), percent: match[3], hard: match[4] },
    ],
  },
  {
    re: /^文件太大：需要 (\d+) 个分片，超过 S3 的 (\d+) 上限。$/,
    build: (match) => [
      "文件太大：需要 {parts} 个分片，超过 S3 的 {max} 上限。",
      { parts: match[1], max: match[2] },
    ],
  },
  {
    re: /^分片不完整：(\d+)\/(\d+)。$/,
    build: (match) => ["分片不完整：{done}/{total}。", { done: match[1], total: match[2] }],
  },
];

export function translateMessage(message: string, locale: Locale): string {
  const table = locale === "zh" ? ZH : EN;
  const direct = table[message];
  if (direct) return fill(direct);
  const translate = (key: string) => table[key] ?? key;
  for (const entry of DYNAMIC_MESSAGES) {
    const match = message.match(entry.re);
    if (!match) continue;
    const [key, vars] = entry.build(match, translate);
    return fill(table[key] ?? key, vars);
  }
  return message;
}

/** Translate a Chinese source string into the active locale. */
export type Translate = (source: string, vars?: Record<string, string | number>) => string;

type I18nValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  t: Translate;
};

const ZH: Record<string, string> = {
  "Overview": "概览",
  "Your Cloudflare R2 storage at a glance.": "你的 Cloudflare R2 存储概览。",
  "Last 30 days": "最近 30 天",
  "{count} folder": "{count} 个文件夹",
  "{count} folders": "{count} 个文件夹",
  "{count} file": "{count} 个文件",
  "{count} files": "{count} 个文件",
  "{count} account": "{count} 个账号",
  "{count} accounts": "{count} 个账号",
  "{count} connection": "{count} 个连接",
  "{count} connections": "{count} 个连接",
  "{count} bucket": "{count} 个存储桶",
  "{count} buckets": "{count} 个存储桶",

  "Refresh": "刷新",
  "Add connection": "添加连接",
  "Retry": "重试",
  "Connections": "连接",
  "Buckets": "存储桶",
  "Objects": "对象",
  "Configured R2 connections": "已配置的 R2 账号",
  "Across all connections": "所有连接合计",
  "Not available": "暂不可用",
  "Cloudflare R2 accounts": "Cloudflare R2 账号",
  "Search buckets": "搜索桶",
  "Cloudflare API Token": "Cloudflare API Token",
  "Filter by connection": "按连接筛选",
  "All connections": "全部连接",
  "No matching buckets.": "没有匹配的桶。",
  "No buckets yet.": "还没有桶。",
  "more buckets": "个更多桶",
  "more connections": "个更多连接",
  "Activity": "活动",
  "operations": "次操作",
  "Less": "少",
  "More": "多",
  "No activity data for this period.": "这个时间范围内没有活动数据。",
  "Storage by bucket": "存储分布",
  "Other buckets": "其他存储桶",
  "No storage data available.": "暂无可用的存储数据。",
  "No operation data available.": "暂无可用的操作数据。",
  "Failed": "失败",
  "Connected": "已连接",
  "Needs attention": "需要处理",
  "Error": "错误",
  "Checking": "检查中",
  "Unknown": "未知",
  "Current storage": "当前存储",
  "Latest snapshot": "最近一次统计",
  "Open a bucket to manage files": "打开一个存储桶来管理文件",
  "Storage distribution across buckets": "各桶的存储分布",
  "Tracked objects": "已统计的对象总数",
  "{percent}% of tracked storage": "占已统计存储空间的 {percent}%",
  "Total storage": "总存储",
  "API Requests": "API 请求",
  "Requests by operation · Last 30 days": "按操作统计的请求 · 最近 30 天",
  "Top 5": "前 5 项",
  "Total requests": "总请求数",
  "Updated at": "统计于",
  "Average per day": "日均",
  "Recent Operations": "最近操作",
  "Search": "搜索",
  "24h": "24 小时",
  "7d": "7 天",
  "14d": "14 天",
  "30d": "30 天",
  "Bucket": "存储桶",
  "Recorded by LinkR2": "由 LinkR2 记录",
  "recent": "条",
  "Success": "成功",
};

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  // Set before children render so date formatting matches the active locale
  // in the same pass instead of lagging one render behind.
  setDateLocale(locale);
  setErrorTranslator((message) => translateMessage(message, locale));

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, locale);
    } catch {
      // Keep the current session usable when storage is disabled.
    }
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((current) => (current === "zh" ? "en" : "zh"));
  }, []);

  const t = useCallback(
    (source: string, vars?: Record<string, string | number>) =>
      fill(locale === "zh" ? (ZH[source] ?? source) : (EN[source] ?? source), vars),
    [locale],
  );

  const value = useMemo(
    () => ({ locale, setLocale, toggleLocale, t }),
    [locale, setLocale, toggleLocale, t],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error("useI18n must be used inside I18nProvider");
  return value;
}

export function registerEnglish(messages: Record<string, string>) {
  Object.assign(EN, messages);
}

Object.assign(EN, {
  "前缀搜索": "Prefix search",
  "扫描上限": "Scan limit",
  "{count} 页": "{count} pages",
  "全选": "Select all",
  "已选 {count} 项": "{count} selected",
  "清空选择": "Clear selection",

  "更多操作": "More actions",
  "每页最多 1000 个对象，消耗 1 次 Class A。本次最多扫描 {pages} 页，约 {objects} 个对象，可随时停止，结果缓存 60 秒。": "Each page holds up to 1,000 objects and costs one Class A operation. This scan stops at {pages} pages (about {objects} objects), can be cancelled, and is cached for 60 seconds.",
  "已达上限": "Limit reached",
  "搜索前缀，回车": "Search prefix, press Enter",
  "账号名称": "Account name",
  "例如 name@example.com": "For example name@example.com",
  "页面": "Pages",
  "执行命令或跳转": "Run a command or jump to…",
  "没有匹配结果": "No matches",
  "↑↓ 选择 · ↵ 打开 · Esc 关闭": "↑↓ to navigate · ↵ to open · Esc to close",
  "添加连接": "Add connection",
  "编辑": "Edit",
  "测试": "Test",
  "没有桶": "No buckets",
  "设置连接 {name}": "Settings for {name}",
  "有 {count} 个未完成的上传。重新选择同一个文件继续。":
    "{count} unfinished uploads. Pick the same files again to resume.",
  "读取中…": "Loading…",
  "全选当前列出的文件": "Select all listed files",
  "这里没有文件": "No files here",
  "这个桶是空的": "This bucket is empty",
  "拖入文件，或从上面的按钮上传。": "Drop files here, or upload from the buttons above.",
  "没有匹配项": "No matches",
  "换一个关键词试试。": "Try a different keyword.",
  "清除筛选": "Clear filter",
  "名称": "Name",
  "大小": "Size",
  "修改时间": "Modified",
  "操作 {name}": "Actions for {name}",
  "选择 {name}": "Select {name}",
  "详情": "Details",
  "预览": "Preview",
  "重命名 / 移动": "Rename / move",
  "复制到": "Copy to",
  "复制链接": "Copy link",
  "下载": "Download",
  "删除": "Delete",
  "打开": "Open",
  "已选 {count}": "Selected {count}",
  "取消": "Cancel",
  "存储趋势": "Storage trend",
  "目标存储桶": "Target bucket",
  "移动 {count} 个文件": "Move {count} files",
  "复制 {count} 个文件": "Copy {count} files",
  "目标目录": "Target folder",
  "留空表示根目录": "Leave empty for the bucket root",
  "文件会保留原名，放进这个目录；同名文件会被覆盖。": "Files keep their names and go into this folder; existing files with the same name are overwritten.",
  "将消耗 {total} 次 Class A：复制 {copies} 次 + 删除源文件 {deletes} 次。": "Uses {total} Class A operations: {copies} copies plus {deletes} deletes.",
  "将消耗 {total} 次 Class A。": "Uses {total} Class A operations.",
  "目标和源目录相同，移动没有意义。": "The target folder matches the source, so moving does nothing.",
  "已移动 {done} 个，{failed} 个失败。": "Moved {done}, {failed} failed.",
  "已复制 {done} 个，{failed} 个失败。": "Copied {done}, {failed} failed.",
  "已移动 {count} 个文件。": "Moved {count} files.",
  "已复制 {count} 个文件。": "Copied {count} files.",

  "总存储 {used} / {limit}": "Total storage {used} / {limit}",
  "新建存储桶": "New bucket",
  "创建": "Create",
  "桶名": "Bucket name",
  "小写字母、数字和连字符，3-63 位。创建后不能改名。": "Lowercase letters, numbers, and hyphens, 3-63 characters. The name cannot be changed later.",
  "将创建在连接 {name} 所属的 Cloudflare 账号下。": "Creates the bucket in the Cloudflare account of {name}.",
  "这个连接限定了桶 {bucket}，创建新桶需要先在连接设置里清除 Bucket。": "This connection is pinned to bucket {bucket}. Clear the bucket restriction in the connection settings before creating a bucket.",
  "Access Key ID 不能为空。": "Access Key ID is required.",
  "Cloudflare Analytics 没有返回这个账户的数据。": "Cloudflare Analytics returned no data for this account.",
  "Content-Type 过长。": "Content-Type is too long.",
  "Endpoint 不能为空。": "Endpoint is required.",
  "R2 没有返回 UploadId。": "R2 did not return an upload ID.",
  "Secret Access Key 不能为空。": "Secret Access Key is required.",
  "Vault 已经初始化。": "The vault is already initialized.",
  "Vault 已锁定。": "The vault is locked.",
  "Vault 文件损坏，无法读取。": "The vault file is corrupted and cannot be read.",
  "Vault 无法解密。": "The vault cannot be decrypted.",
  "key 不能为空。": "Key is required.",
  "key 不能以 / 开头。": "Key cannot start with /.",
  "key 不能以 / 结尾。": "Key cannot end with /.",
  "key 不能超过 1024 字节。": "Key cannot exceed 1024 bytes.",
  "keys 里每个元素都必须是字符串。": "Every item in keys must be a string.",
  "partNumber 必须是 1 到 10000 之间的整数。": "partNumber must be an integer between 1 and 10000.",
  "parts 不能为空。": "Parts cannot be empty.",
  "parts 不能超过 10000 个。": "At most 10000 parts are allowed.",
  "parts 里每个元素都必须是对象。": "Every item in parts must be an object.",
  "prefix 不能超过 1024 字节。": "Prefix cannot exceed 1024 bytes.",
  "uploadId 过长。": "uploadId is too long.",
  "一次最多删除 1000 个对象。": "Delete at most 1000 objects at a time.",
  "一次最多移动或复制 100 个文件。": "Move or copy at most 100 files at a time.",
  "主密码不正确。": "Incorrect master password.",
  "主密码至少 8 位。": "The master password needs at least 8 characters.",
  "主密码过长。": "The master password is too long.",
  "先创建主密码。": "Create a master password first.",
  "存储桶不是空的，先删除里面的对象。": "The bucket is not empty. Delete its objects first.",
  "文件夹路径不能以 / 开头。": "Folder path cannot start with /.",
  "文件夹路径不能包含 ..。": "Folder path cannot contain ..",
  "文件夹路径不能超过 1024 字节。": "Folder path cannot exceed 1024 bytes.",
  "桶名不合法。": "Invalid bucket name.",
  "源 key 和目标 key 不能相同。": "Source and destination keys must differ.",
  "缺少 key。": "Missing key.",
  "缺少 uploadId。": "Missing uploadId.",
  "请求体需要包含 key。": "The request body needs a key.",
  "请求体需要包含 prefix。": "The request body needs a prefix.",
  "请求体需要包含 sourceKey 和 destinationKey。": "The request body needs sourceKey and destinationKey.",
  "请求体需要包含非空的 keys 数组。": "The request body needs a non-empty keys array.",
  "请求体需要是对象。": "The request body must be an object.",
  "账号缺少 Cloudflare Account ID，无法查询 Analytics。": "The account has no Cloudflare Account ID, so Analytics cannot be queried.",
  "这个账号还没有配置 Analytics Token。": "This account has no Analytics token yet.",
  "这个连接不能列出桶。给连接填 Bucket，或换一个有 ListBuckets 权限的 Token。": "This connection cannot list buckets. Set a bucket on the connection or use a token with ListBuckets permission.",
  "如何获取 Access Key？": "How do I get an Access Key?",
  "创建和删除存储桶需要 Admin Read & Write 权限的 Token。": "Creating and deleting buckets needs a token with Admin Read & Write permission.",
  "无法列出存储桶": "Cannot list buckets",
  "修复": "Fix",

  "打开 Cloudflare Dashboard → R2 → Manage R2 API Tokens → Create API Token。": "Open the Cloudflare dashboard → R2 → Manage R2 API Tokens → Create API Token.",
  "只管理文件选 Object Read & Write；要列出、创建或删除存储桶，选 Admin Read & Write。": "Choose Object Read & Write for files only; choose Admin Read & Write to list, create, or delete buckets.",
  "复制 Access Key ID 和 Secret Access Key；Secret 只显示一次。": "Copy the Access Key ID and Secret Access Key; the secret is shown only once.",
  "如果 Token 只能访问一个桶，把桶名填到上面的 Bucket，LinkR2 就不会去列桶。": "If the token can only reach one bucket, put its name in Bucket above and LinkR2 will not list buckets.",

  "Access Key 和 Secret 不能为空。": "Access Key and Secret are required.",
  "Cloudflare Analytics 返回错误。": "Cloudflare Analytics returned an error.",
  "Endpoint 不是合法 URL。": "Endpoint is not a valid URL.",
  "Origin 不被允许。": "Origin is not allowed.",
  "R2 拒绝了请求：检查 Token 权限和连接绑定的 Bucket。": "R2 rejected the request. Check the token permissions and the bucket bound to this connection.",
  "R2 请求失败，详情见服务端日志。": "The R2 request failed. See the server logs for details.",
  "先添加一个 R2 连接。": "Add an R2 connection first.",
  "分片上传不存在或已过期。": "The multipart upload does not exist or has expired.",
  "分片太小：除最后一片外，每片至少 5 MiB。": "Part is too small: every part except the last needs at least 5 MiB.",
  "分片校验失败：某个分片的 ETag 或顺序不对，可能没有传成功。": "Part validation failed: an ETag or the order is wrong, possibly an incomplete upload.",
  "复制/移动": "Copy / move",
  "浏览/列表": "Browse / list",
  "对象不存在。": "Object not found.",
  "尝试太多，请 5 分钟后再试。": "Too many attempts. Try again in 5 minutes.",
  "接口不存在。": "Endpoint not found.",
  "桶不存在，或 Token 没有访问这个桶的权限。": "The bucket does not exist, or the token cannot access it.",
  "没有选择文件。": "No files selected.",
  "活动数据不合法。": "Invalid activity payload.",
  "目标路径与源文件相同。": "The target path matches the source file.",
  "认证失败：检查这个连接的 Access Key / Secret。": "Authentication failed. Check this connection's Access Key and Secret.",
  "连接缺少 Endpoint、Access Key 或 Secret。": "The connection is missing an endpoint, Access Key, or Secret.",
  "这个连接没有创建存储桶的权限。": "This connection cannot create buckets.",
  "这个连接没有删除存储桶的权限。": "This connection cannot delete buckets.",
  "连接不存在。": "Connection not found.",
  "连接缺少有效的 Cloudflare Account ID。": "The connection has no valid Cloudflare Account ID.",
  "没有拿到 uploadId。": "No uploadId returned.",
  "没有拿到 ETag。检查桶 CORS 的 ExposeHeaders 是否包含 ETag。": "No ETag returned. Check that the bucket CORS exposes the ETag header.",
  "这个连接只允许访问桶：{bucket}": "This connection only allows bucket {bucket}.",
  "这个连接限定在桶 {bucket}，不能创建新桶。先去掉连接里的 Bucket 限制。": "This connection is pinned to bucket {bucket}. Remove the bucket restriction before creating a bucket.",
  "对象 {key} 没有可读取的内容。": "Object {key} has no readable content.",
  "分片 {partNumber} 的 ETag 不合法。": "Invalid ETag for part {partNumber}.",
  "分片 {partNumber} 重复。": "Duplicate part {partNumber}.",
  "无法确认当前用量，已按偏好阻止{action}。": "Usage cannot be verified, so {action} is blocked by your quota preferences.",
  "{action}已被额度偏好阻止：{label} {percent}% 已达到 {hard}% 上限。": "{action} is blocked by quota preferences: {label} at {percent}% reached the {hard}% limit.",
  "文件太大：需要 {parts} 个分片，超过 S3 的 {max} 上限。": "File is too large: it needs {parts} parts, above the S3 limit of {max}.",
  "分片不完整：{done}/{total}。": "Incomplete parts: {done}/{total}.",

  "已创建存储桶 {name}": "Created bucket {name}",
  "删除存储桶": "Delete bucket",
  "存储桶操作 {name}": "Bucket actions for {name}",
  "存储桶必须是空的才能删除，此操作不可恢复。": "The bucket must be empty to delete it. This cannot be undone.",
  "输入桶名以确认：{name}": "Type the bucket name to confirm: {name}",
  "已删除存储桶 {name}": "Deleted bucket {name}",
  "桶名需为 3-63 位小写字母、数字或连字符，且不能以连字符开头或结尾。": "Bucket names need 3-63 lowercase letters, numbers, or hyphens, and cannot start or end with a hyphen.",

  "目标目录已有 {count} 个同名文件。选择处理方式后开始上传。": "{count} files with the same names already exist. Choose how to handle them before uploading.",
  "先选一个预设，再按需微调。预设只影响“达到阈值时”的行为，不会改变账号额度。": "Start from a preset, then fine-tune. Presets only change what happens at a threshold; they do not change the account quota.",
  "达到这个比例后在用量中心显示注意；基于账号额度，例如 10 GB 的 80% 是 8 GB。": "Warnings appear in Usage once this share is reached, based on the account quota (80% of 10 GB is 8 GB).",
  "Analytics 不可用、本地扫描失败时使用。均衡预设默认允许，严格预设默认阻止。": "Used when Analytics is unavailable or a local scan fails. Balanced allows it by default; strict blocks it.",
  "Cloudflare 不提供 R2 硬性 spend cap；这些规则只约束本应用发起的请求。": "Cloudflare does not offer a hard R2 spend cap; these rules only constrain requests from this app.",
  "下载会产生 Class B；删除和恢复数据优先，不参与阻止规则。": "Downloads cost Class B; deletes and recovery take priority and are never blocked.",
  "其他 S3 客户端、Cloudflare 控制台和已签发的 presigned URL 不受这些偏好约束。": "Other S3 clients, the Cloudflare dashboard, and already-issued presigned URLs ignore these preferences.",
  "账号额度在“设置”里配置；警告线和硬上限在“偏好设置”里按额度百分比配置。": "Account quotas live in Settings; warning and hard limits are configured as percentages in Preferences.",
  "添加第一个连接": "Add your first connection",
  "本地优先的 Cloudflare R2 控制台。你的密钥和主密码只保存在这台设备。": "A local-first Cloudflare R2 console. Your keys and master password stay on this device.",
  "连接你的 R2 账号，之后可以继续添加更多连接。": "Connect your R2 account; you can add more connections later.",
  "多个连接可以共享同一个 Cloudflare 账号额度。": "Several connections can share one Cloudflare account quota.",
  "预警线、额度上限和提前阻止都在本地设置。": "Warnings, quota limits, and early blocking are configured locally.",
  "需要 Account ID、Access Key 和 Secret。Bucket 可以稍后设置。": "You need the Account ID, Access Key, and Secret. The bucket can be set later.",
  "这些规则只作用于 LinkR2 发起的请求，不会阻止 Cloudflare 计费或其他客户端。": "These rules only apply to requests from LinkR2; they do not stop Cloudflare billing or other clients.",
  "仅列出部分条目，单文件超过 5 MB 的不展开。": "Only part of the archive is listed; entries over 5 MB are not expanded.",


  "暂无操作记录": "No operations recorded yet",
  "上传、下载、删除、移动等操作会记录在这里。": "Uploads, downloads, deletes, and moves will appear here.",
  "最近 30 天": "Last 30 days",
  "存储桶": "Buckets",
  "概览": "Overview",
  "分享链接": "Share link",
  "分享": "Share",
  "有效期": "Expires in",
  "下载时的文件名": "Download file name",
  "将为 {count} 个文件各生成一条链接。": "Generates one link per file for {count} files.",
  "本次生成": "Generated now",
  "全部复制": "Copy all",
  "最近生成": "Recently generated",
  "已过期": "Expired",
  "{count} 分钟": "{count} min",
  "{count} 小时": "{count} h",
  "{count} 天": "{count} d",
  "{count} 秒": "{count} s",
  "生成链接": "Generate link",
  "生成中…": "Generating…",
  "15 分钟": "15 minutes",
  "1 小时": "1 hour",
  "24 小时": "24 hours",
  "7 天": "7 days",
  "预签名链接在过期前一直有效，无法撤销；需要立即失效只能轮换 Access Key。": "Presigned links stay valid until they expire and cannot be revoked; rotate the Access Key to invalidate them immediately.",

  "对象数趋势": "Object count trend",
  "30 天前": "30 days ago",
  "现在": "Now",
  "暂无趋势数据。": "No trend data yet.",

  "打包 {count} 个文件": "Packed {count} files",
  "完成": "Done",
  "失败": "Failed",
  "已取消": "Canceled",
  "对象详情": "Object details",
  "最后修改": "Last modified",
  "Content-Type": "Content-Type",
  "自定义元数据": "Custom metadata",
  "读取元数据…": "Reading metadata…",
  "重试": "Retry",
  "已复制对象 key": "Object key copied",
  "复制失败，请手动选择。": "Copy failed. Select the text manually.",
  "详情 {name}": "Details for {name}",
  "下载 {name}": "Download {name}",
  "扫描整个桶": "Scan entire bucket",
  "扫描失败": "Scan failed",
  "扫描中…": "Scanning…",
  "扫描完成": "Scan complete",
  "已停止": "Stopped",
  "开始扫描": "Start scan",
  "全局搜索": "Global search",
  "已扫描 {count} 个对象": "Scanned {count} objects",
  "{count} 次 List": "{count} List calls",
  "{count} 个匹配": "{count} matches",
  "扫描中，匹配的文件会出现在这里…": "Scanning. Matching files will appear here.",
  "没有匹配的文件。": "No matching files.",
  "可以关闭后重试。": "Close and try again.",
  "关闭": "Close",
  "停止": "Stop",
  "一次最多打包 100 个文件。": "You can pack up to 100 files at a time.",
});

Object.assign(EN, {
  "{count} 个连接": "{count} connections",
  "用量说明": "Usage guide",
  "Cloudflare 账号": "Cloudflare account",
  "未同步": "Not synced",
  "尚未同步": "Not synced yet",
  "额度": "Quota",
  "账号额度在“设置”里配置；警告线和硬上限在“偏好设置”里按额度百分比配置。":
    "Account quota is configured in Settings. Warning and hard limits are percentages configured in Preferences.",
});

Object.assign(EN, {
  "用量与额度": "Usage & quota",
  "额度按账号共享；阻止规则在偏好设置中调整。": "Quota is shared within the account; blocking rules are configured in Preferences.",
  "账号名称（本地）": "Account name (local)",
  "邮箱或易记名称": "Email or a memorable name",
  "存储额度（GB）": "Storage quota (GB)",
  "Class A（万次）": "Class A (×10k)",
  "Class B（万次）": "Class B (×10k)",
  "读取用量…": "Reading usage…",
  "已保存，留空保持": "Saved — leave blank to keep",
  "可选，Account Analytics Read": "Optional, Account Analytics Read",
});

Object.assign(EN, {
  "偏好已保存": "Preferences saved",
  "控制额度达到阈值时，哪些操作应该被阻止。": "Choose which operations are blocked when quota thresholds are reached.",
  "管理账号额度": "Manage account quotas",
  "保存偏好": "Save preferences",
  "额度策略": "Quota policy",
  "先选一个预设，再按需微调。预设只影响“达到阈值时”的行为，不会改变账号额度。":
    "Start with a preset, then fine-tune. Presets only change behavior at thresholds; they do not change account quotas.",
  "只观察": "Observe",
  "不阻止任何操作，只显示警告。": "Block nothing; only show warnings.",
  "均衡": "Balanced",
  "阻止上传和复制；浏览、下载、删除保持可用。": "Block uploads and copies; browsing, downloads, and deletes stay available.",
  "严格": "Strict",
  "达到上限后阻止上传、复制、下载和浏览；删除仍可用。": "At the limit, block uploads, copies, downloads, and browsing; deletes remain available.",
  "达到硬上限时阻止": "Block at hard limit",
  "上传与新建文件": "Uploads and new files",
  "单文件上传、multipart、新建文件夹。": "Single uploads, multipart uploads, and new folders.",
  "复制与移动": "Copy and move",
  "复制对象和移动/重命名。": "Copy objects and move/rename.",
  "阻止签发新的下载 URL；已签发的 URL 在到期前仍可用。": "Block new download URLs; already-issued URLs work until they expire.",
  "浏览与列表": "Browsing and listing",
  "阻止列桶、列目录等 Class A 浏览操作。": "Block Class A browsing operations such as listing buckets and folders.",
  "删除对象和文件夹始终允许，避免额度锁死数据。": "Deleting objects and folders is always allowed so quota can never lock your data.",
  "按哪些指标判断": "Which metrics to check",
  "当前账号总存储量。": "Total storage for the account.",
  "写入、列表等操作。": "Writes, listings, and similar operations.",
  "读取、下载等操作。": "Reads, downloads, and similar operations.",
  "警告阈值（%）": "Warning threshold (%)",
  "达到这个比例后在用量中心显示注意；基于账号额度，例如 8 GB 的 80% 是 6.4 GB。":
    "Show a warning in Usage at this percentage of account quota; e.g. 80% of 8 GB is 6.4 GB.",
  "达到这个比例后执行上面的阻止规则；可以设成 90% 来提前止损。":
    "Apply the blocking rules at this percentage; set 90% for an earlier stop.",
  "无法确认用量时": "When usage is unknown",
  "允许操作，只提示": "Allow with a warning",
  "阻止可能产生费用的操作": "Block billable actions",
  "Analytics 不可用、本地扫描失败时使用。均衡预设默认允许，严格预设默认阻止。":
    "Used when Analytics is unavailable or the local scan fails. Balanced allows; Strict blocks.",
  "Cloudflare 不提供 R2 硬性 spend cap；这些规则只约束本应用发起的请求。":
    "Cloudflare has no hard R2 spend cap; these rules only constrain requests from this app.",
  "恢复均衡默认": "Restore balanced defaults",
  "Cloudflare 侧边界": "Cloudflare boundary",
  "下载会产生 Class B；删除和恢复数据优先，不参与阻止规则。":
    "Downloads generate Class B; deletes and data recovery take priority and are never blocked.",
  "其他 S3 客户端、Cloudflare 控制台和已签发的 presigned URL 不受这些偏好约束。":
    "Other S3 clients, the Cloudflare dashboard, and already-issued presigned URLs are not affected.",
});

Object.assign(EN, {
  "Account ID 或 Endpoint 要填。": "Account ID or Endpoint is required.",
  "Access Key 和 Secret 都要填。": "Access Key and Secret are required.",
  "还要填 Secret。": "Secret is required.",
  "编辑连接": "Edit connection",
  "32 位 Account ID 或 https://…": "32-character Account ID or https://…",
  "留空保持不变": "Leave blank to keep",
  "Bucket（可选）": "Bucket (optional)",
  "可选，例如 my-bucket": "Optional, e.g. my-bucket",
  "添加连接": "Add connection",
});

Object.assign(EN, {
  "读取元数据…": "Reading metadata…",
  "自定义元数据": "Custom metadata",
  "文件超过 {size}，暂不解析内容。": "File is larger than {size}; content preview is skipped.",
  "读取失败（HTTP {status}）": "Read failed (HTTP {status})",
  "不支持预览这个类型。": "Preview is not supported for this type.",
  "加载中…": "Loading…",
  "全局搜索": "Global search",
  "已扫描 {count} 个对象": "Scanned {count} objects",
  "{count} 次 List": "{count} List calls",
  "{count} 个匹配": "{count} matches",
  "扫描中，匹配的文件会出现在这里…": "Scanning. Matching files will appear here.",
  "可以关闭后重试。": "Close and try again.",
  "没有匹配的文件。": "No matching files.",
  "详情 {name}": "Details for {name}",
  "下载 {name}": "Download {name}",
});

Object.assign(EN, {
  "删除 {count} 个文件": "Delete {count} files",
  "仅空文件夹可以删除。": "Only empty folders can be deleted.",
  "删除后不可恢复。": "This cannot be undone.",
  "仅删除云端": "Delete from cloud only",
  "删除云端并移除本地原图": "Delete from cloud and trash originals",
  "…还有 {count} 个": "…and {count} more",
  "目标目录已有 {count} 个同名文件。选择处理方式后开始上传。":
    "The destination already has {count} files with these names. Choose how to continue.",
  "将对整个桶": "This will recursively scan the entire bucket",
  "递归扫描，查找 key 包含“{query}”的对象。": "for keys containing “{query}”.",
  "每页最多 1000 个对象，消耗 1 次 Class A。大桶可能产生较多请求；扫描中可以停止，结果不会自动缓存。":
    "Each page holds up to 1,000 objects and costs one Class A request. Large buckets can take many requests; you can stop at any time. Results are not cached.",
});

Object.assign(EN, {
  "连接失败": "Connection failed",
  "加载文件列表": "Loading files",
});

Object.assign(EN, {
});

Object.assign(EN, {
  "已刷新": "Refreshed",
});

Object.assign(EN, {
  "已跳过 {count} 个同名文件。": "Skipped {count} duplicate files.",
  "已跳过 {count} 个重复路径的输入。": "Skipped {count} inputs with duplicated destination paths.",
  "已重命名 {count} 个同名文件。": "Renamed {count} duplicate files.",
  "本批输入中有 {count} 个重复的目标路径。": "This batch has {count} duplicated destination paths.",
  "同批重复路径在跳过或覆盖时只上传一份；自动重命名会为每份生成唯一名称。":
    "Duplicated paths upload once under Skip or Overwrite; Auto rename gives each file a unique name.",
  "检查同名文件时服务端返回了重复的分页令牌，已停止上传。":
    "The server returned a repeated pagination token while checking for existing files; the upload stopped.",
  "{name} 正在上传，已跳过重复选择。": "{name} is already uploading; duplicate selection skipped.",
  "准备分片…": "Preparing parts…",
  "完成 · {parts} 片": "Done · {parts} parts",
  "完成 · {parts} 片（恢复 {resumed} 片）": "Done · {parts} parts ({resumed} resumed)",
  "已取消": "Canceled",
  "创建空文件夹失败：{message}": "Couldn't create empty folders: {message}",
  "没有可用的桶。": "No bucket available.",
  "无法检查同名文件：{message}": "Couldn't check duplicate files: {message}",
  "一次最多打包 100 个文件。": "You can pack up to 100 files at once.",
  "已删除 {name}": "Deleted {name}",
  "文件夹名不能为空。": "Folder name can't be empty.",
  "文件夹名不能包含 ..。": "Folder name can't contain \"..\".",
  "已创建文件夹 {name}/": "Created folder {name}/",
  "目标 key 不能为空。": "Destination key can't be empty.",
  "目标 key 和原 key 相同。": "Destination key is the same as the source.",
  "目标 key 不能以 / 开头或结尾。": "Destination key can't start or end with /.",
  "已移动 {name}": "Moved {name}",
  "已复制到 {target}": "Copied to {target}",
  "已删除 {count} 个，{failed} 个失败。": "Deleted {count}; {failed} failed.",
  "已删除 {count} 个文件。": "Deleted {count} files.",
  "文件夹不是空的，先删除里面的文件。": "Folder isn't empty. Delete its contents first.",
  "删除文件夹失败，详情见服务端日志。": "Couldn't delete folder. Check server logs.",
  "已删除文件夹 {name}/": "Deleted folder {name}/",
  "连接正常 · {count} 个桶": "Connection OK · {count} buckets",
  "已删除连接 {name}": "Deleted connection {name}",
  "读取拖入的文件夹失败：{message}": "Couldn't read dropped folders: {message}",
  "连接 R2": "Connect R2",
  "添加第一个连接。": "Add your first connection.",
  "先选择一个桶。": "Select a bucket first.",
  "加载更多": "Load more",
  "…还有 {count} 个": "…and {count} more",
  "取消上传": "Cancel upload",
  "移除": "Remove",
  "失败": "Failed",
  "完成": "Done",
  "当前路径": "Current path",
  "选择连接": "Select connection",
  "选择存储桶": "Select bucket",
});

Object.assign(EN, {
  "没有可展示的数据。": "No data to display.",
  "仅显示前 {count} 行。": "Showing the first {count} rows.",
  "Word 解析失败。": "Couldn't parse the Word document.",
  "解析文档…": "Parsing document…",
  "Excel 解析失败。": "Couldn't parse the Excel workbook.",
  "解析表格…": "Parsing spreadsheet…",
  "没有工作表。": "No worksheets.",
  "ZIP 解析失败。": "Couldn't parse the ZIP archive.",
  "解析压缩包…": "Parsing archive…",
  "压缩包是空的。": "The archive is empty.",
  "仅列出部分条目，单文件超过 5 MB 的不展开。":
    "Only some entries are listed; files over 5 MB aren't expanded.",
  "… 还有 {count} 项": "…and {count} more",
  "JSON 解析失败": "Couldn't parse JSON",
  "HTML 预览": "HTML preview",
});

Object.assign(EN, {
  "复制内容": "Copy content",
  "已复制内容": "Content copied",
  "复制内容失败": "Couldn't copy content",
  "富预览": "Rich preview",
  "原格式": "Source",
  "编辑源码": "Edit source",
  "富文本": "Rich text",
  "文本格式": "Text formatting",
  "图片宽度": "Image width",
  "原始尺寸": "Original size",
  "撤销": "Undo",
  "重做": "Redo",
  "正文": "Paragraph",
  "一级标题": "Heading 1",
  "二级标题": "Heading 2",
  "加粗": "Bold",
  "斜体": "Italic",
  "删除线": "Strikethrough",
  "引用": "Quote",
  "无序列表": "Bulleted list",
  "有序列表": "Numbered list",
});

Object.assign(EN, {
});

Object.assign(EN, {
  "拖入文件或文件夹到这里": "Drop files or folders here",
  "或使用右上角上传": "or use Upload in the top right",
});

Object.assign(EN, {
  "从 ZIP 导入文件夹": "Import folder from ZIP",
  "ZIP 超过 200 MB，暂不导入。": "ZIP is over 200 MB and can't be imported.",
  "ZIP 解压后超过 512 MB，暂不导入。": "The unzipped ZIP exceeds 512 MB and can't be imported.",
  "这个 ZIP 里没有文件。": "This ZIP has no files.",
  "正在导入 {name}…": "Importing {name}…",
  "正在上传 {count} 个文件…": "Uploading {count} files…",
  "ZIP 导入失败：{message}": "ZIP import failed: {message}",
});

Object.assign(EN, {
  "本地扫描 + 账本 · 本应用": "Local scan + ledger · this app",
});

Object.assign(EN, {
  "Cloudflare Analytics": "Cloudflare Analytics",
});

Object.assign(EN, {
  "指标": "Metrics",
  "平均存储": "Average storage",
  "对象数": "Objects",
});

Object.assign(EN, {
  "返回用量": "Back to usage",
  "这个账号下的连接共享额度与指标。": "Connections in this account share quota and metrics.",
  "未设置 Bucket": "No bucket set",
  "查看指标": "View metrics",
});

Object.assign(EN, {
  "24h": "24h",
  "7d": "7d",
  "14d": "14d",
  "30d": "30d",
  "其他操作 · {count}": "Other · {count}",
  "Bucket": "Bucket",
  "全部桶": "All buckets",
  "计数": "Count",
  "速率": "Rate",
  "全屏": "Fullscreen",
  "带宽": "Bandwidth",
  "对象": "Objects",
  "操作": "Operations",
  "配置 Analytics Token": "Configure Analytics Token",
  "这个时间范围内没有数据。": "No data in this time range.",
  "上传": "Upload",
  "下载": "Download",
});

Object.assign(EN, {
  "欢迎使用 LinkR2": "Welcome to LinkR2",
  "本地优先的 Cloudflare R2 控制台。你的密钥和主密码只保存在这台设备。":
    "A local-first Cloudflare R2 console. Your keys and master password stay on this device.",
  "连接你的 R2 账号，之后可以继续添加更多连接。":
    "Connect your R2 account. You can add more connections later.",
  "本地加密": "Local encryption",
  "主密码和密钥不离开本机。": "Your master password and keys never leave this machine.",
  "按账号管理": "Account based",
  "多个连接可以共享同一个 Cloudflare 账号额度。":
    "Multiple connections can share one Cloudflare account's quota.",
  "用量保护": "Usage guardrails",
  "预警线、额度上限和提前阻止都在本地设置。":
    "Warning lines, limits, and early blocking are configured locally.",
  "开始设置": "Get started",
  "设置额度保护": "Set up quota protection",
  "还没有连接": "No connection yet",
  "需要 Account ID、Access Key 和 Secret。Bucket 可以稍后设置。":
    "Account ID, Access Key, and Secret are required. You can set a bucket later.",
  "连接已添加，继续设置额度。": "Connection added. Continue to quota setup.",
  "保护规则": "Guardrails",
  "80% 时显示预警": "Warning at 80%",
  "100% 时阻止新请求": "Block new requests at 100%",
  "提前阻止": "Early blocking",
  "阻止于": "Block at",
  "这些规则只作用于 LinkR2 发起的请求，不会阻止 Cloudflare 计费或其他客户端。":
    "These rules only apply to requests made by LinkR2. They do not stop Cloudflare billing or other clients.",
  "以后再说": "Later",
  "跳过引导": "Skip",
  "完成设置": "Finish setup",
  "设置步骤": "Setup steps",
  "了解 LinkR2": "Overview",
  "本地加密与账号架构": "Local encryption & accounts",
  "连接 R2 账号": "Connect R2",
  "配置 S3 密钥与 API 令牌": "S3 keys & API token",
  "额度保护": "Quota guard",
  "设置预警线与止损阈值": "Warnings & hard stop",
  "所有密钥均使用 AES-GCM 加密保存在本机。":
    "All credentials are encrypted with AES-GCM on this device.",
  "Account ID 与 R2 S3 密钥": "Account ID & R2 S3 keys",
  "必需": "Required",
  "推荐使用 Admin Read & Write 权限，支持建桶、列桶与文件管理。":
    "Admin Read & Write is recommended for listing, creating buckets, and managing files.",
  "统一 Cloudflare API Token": "Unified Cloudflare API Token",
  "可选": "Optional",
  "一个令牌同时解锁用量分析、公开访问域名与 CORS 规则管理。":
    "One token unlocks usage analytics, public domains, and CORS management.",
  "添加更多": "Add another",
  "上一步": "Back",
  "继续": "Continue",
  "存储额度": "Storage",
  "万次": "×10k",
  "预警": "warn",
  "阻止": "block",
  "粘贴生成的 Cloudflare API Token": "Paste your Cloudflare API Token",
  "已预选所需权限，打开后直接生成即可。": "Required permissions are pre-selected — just click Create.",
  "一键生成 Token": "Create token",
  "前往获取": "Get keys",
  "Cloudflare API Token（可选）": "Cloudflare API Token (optional)",
  "一键前往 Cloudflare 生成": "Create in Cloudflare",
  "点上方链接已为你预选好全部权限（Analytics、R2、Zone、DNS），直接点击生成即可。解锁用量统计、公开域名与 CORS。":
    "Opens Cloudflare with Analytics, R2, Zone & DNS permissions pre-selected. Unlocks usage, public domains, and CORS.",
  "如何获取密钥与 API Token？": "How to get keys & API Token?",
  "前往 R2 → Manage R2 API Tokens，推荐选 Admin Read & Write，复制 Access Key ID 与 Secret。":
    "Go to R2 → Manage R2 API Tokens, pick Admin Read & Write, and copy Access Key ID & Secret.",
  "点击上方「一键前往 Cloudflare 生成」，所需权限已预选好，点 Continue → Create Token 即可。":
    "Click 'Create in Cloudflare' above — permissions are pre-filled; just click Continue → Create Token.",
});

Object.assign(EN, {
  "达到这个比例后在用量中心显示注意；基于账号额度，例如 10 GB 的 80% 是 8 GB。":
    "Show a warning in Usage at this percentage; based on account quota, e.g. 80% of 10 GB is 8 GB.",
});

Object.assign(EN, {
  "查看设置": "Review settings",
});

Object.assign(EN, {
  "存储额度不能超过 10 GB。": "Storage quota cannot exceed 10 GB.",
  "Class A 不能超过 100 万次。": "Class A cannot exceed 1 million.",
  "Class B 不能超过 1000 万次。": "Class B cannot exceed 10 million.",
  "预警线 {percent}%": "Warning line at {percent}%",
  "额度上限 {percent}%": "Quota limit at {percent}%",
});

Object.assign(EN, {
});

Object.assign(EN, {
  "正在打包 {count} 个文件": "Packing {count} files",
  "打包失败": "Packing failed",
  "已接收 {size}": "Received {size}",
  "取消打包": "Cancel packing",
  "正在打包，请等待完成。": "Packing is already running. Wait for it to finish.",
  "已打包 {count} 个文件": "Packed {count} files",
  "已取消打包。": "Packing canceled.",
});

Object.assign(EN, {
  "选择一个桶开始浏览，或先看看这个账号最近的活动。":
    "Select a bucket to start, or take a look at this account's recent activity.",
});

Object.assign(EN, {
  "工作区": "Workspace",
});

Object.assign(EN, {
  "这个连接还差一步": "One more step for this connection",
  "这个连接需要处理": "This connection needs attention",
  "{name} 的 Token 只被授权访问某个桶，所以 R2 拒绝了列桶请求。填上桶名就能继续，不需要重建 Token。":
    "{name} uses a token that only reaches one bucket, so R2 refused the bucket list. Enter that bucket to continue — no new token needed.",
  "填写桶名": "Enter bucket name",
  "查看怎么修复": "See how to fix it",
  "改用有权限的 Token": "Use a token with more access",
  "连接设置": "Connection settings",
  "修复连接": "Fix connection",
  "正在检测…": "Checking…",
  "重新检测": "Check again",
  "保存并打开": "Save and open",
  "这个 Token 只被授权访问一个桶，所以没有列桶权限。选一种方式，连接就可以正常使用。":
    "This token only reaches a single bucket, so it has no bucket-list permission. Pick one of the options below to get the connection working.",
  "这个连接暂时不可用。可以重新检测，或换一个有效的 Token。":
    "This connection is not usable right now. Check again, or use a valid token.",
  "限定到一个桶": "Pin to one bucket",
  "不用换 Token": "No new token",
  "换一个有权限的 Token": "Use a broader token",
  "需要新的 Secret": "Needs a new secret",
  "桶名": "Bucket",
  "填 Token 能访问的那个桶。保存后 LinkR2 直接打开它，不再请求桶列表。":
    "Enter the bucket this token can reach. LinkR2 opens it directly and stops asking for the bucket list.",
  "打开 R2 的 Manage API Tokens，新建一个 Token。":
    "Open R2 → Manage API Tokens and create a token.",
  "权限选 Object Read & Write；要列桶就选 Admin Read & Write。":
    "Choose Object Read & Write, or Admin Read & Write if LinkR2 should list buckets.",
  "Secret 只显示一次，复制后填到连接设置里。":
    "The secret is shown once; copy it into the connection settings.",
  "打开 Dashboard": "Open Dashboard",
  "重新填写凭证": "Re-enter credentials",
  "只想用一个桶？创建 Token 时选 Specify bucket，再回到左边填桶名，效果一样。":
    "Only need one bucket? Choose Specify bucket when creating the token, then fill in the bucket name on the left — same result.",
  "请填写桶名。": "Enter a bucket name.",
});

Object.assign(EN, {
  "填了它，连接就只访问这个桶，也不需要 ListBuckets 权限。Token 只授权了一个桶时，这是最省事的选择。":
    "With a bucket here the connection only touches that bucket and never needs ListBuckets — the simplest choice when the token is scoped to one bucket.",
  "Token 只能访问一个桶？把桶名填到下面的 Bucket，LinkR2 就不会去列桶。":
    "Token scoped to one bucket? Fill in the Bucket field below and LinkR2 will stop asking for the bucket list.",
});

Object.assign(EN, {
  "选择桶后可同步存储用量。": "Pick a bucket to sync storage usage.",
});

Object.assign(EN, {
  "待同步": "Not synced",
  "选一个桶，或配置 Analytics Token 后同步用量。":
    "Pick a bucket, or add an Analytics Token, to sync usage.",
});

Object.assign(EN, {
  "浅色": "Light",
  "深色": "Dark",
  "跟随系统": "System",
  "主题": "Theme",
  "显示方式": "Display mode",
  "时间范围": "Time range",
});

Object.assign(EN, {
  "主题：{mode}（点击切换）": "Theme: {mode} (click to cycle)",
});

Object.assign(EN, {
  "写入": "Writes",
  "读取": "Reads",
  "复制账号 ID": "Copy account ID",
  "已复制账号 ID": "Account ID copied",
});


Object.assign(EN, {
  "公开域名（可选）": "Public domain (optional)",
  "给这个桶绑定自定义域名后填在这里，复制 Markdown 时就会用永久链接；留空则使用会过期的临时链接。":
    "Fill this in after binding a custom domain to the bucket; Markdown links then use the permanent URL. Leave it empty to use an expiring temporary link.",
  "复制 Markdown": "Copy Markdown",
  "已复制 Markdown 链接": "Markdown copied",
  "已复制 Markdown 链接（临时，配置公开域名后会变成永久链接）":
    "Markdown copied (temporary; set a public domain for permanent links)",
  "公开直链": "Public URL",
  "永久": "Permanent",
  "复制公开链接": "Copy public URL",
  "已复制公开链接": "Public URL copied",
  "已复制": "Copied",
  "编辑": "Edit",
  "编辑文件内容": "Edit file content",
  "{count} 行": "{count} lines",
  "未保存": "Unsaved",
  "格式化 JSON": "Format JSON",
  "JSON 语法错误：{error}": "Invalid JSON: {error}",
  "保存失败（HTTP {status}）": "Save failed (HTTP {status})",
  "已保存更改": "Changes saved",
  "有未保存的修改，确定放弃吗？": "You have unsaved changes. Discard them?",
  "继续编辑": "Keep editing",
  "放弃修改": "Discard",
  "CORS 策略": "CORS policy…",
  "CORS 策略 · {bucket}": "CORS policy · {bucket}",
  "允许 LinkR2 本地直传": "Allow LinkR2 direct upload",
  "公开只读": "Public read-only",
  "可视化": "Visual",
  "支持直接粘贴 Cloudflare R2 控制台的 CORS JSON 数组。":
    "Paste a Cloudflare R2 Dashboard CORS JSON array directly.",
  "当前桶还没有配置 CORS 策略。": "No CORS rules configured for this bucket.",
  "添加规则": "Add rule",
  "删除规则": "Remove rule",
  "规则 #{index}": "Rule #{index}",
  "逗号或换行分隔": "comma or newline separated",
  "清空策略": "Clear policy",
  "已保存 CORS 策略": "CORS policy saved",
  "已清空 CORS 策略": "CORS policy cleared",
  "上传失败：{message}": "Upload failed: {message}",
  "{count} 个文件上传失败：{message}": "{count} files failed to upload: {message}",
  "推荐选择 Admin Read & Write（一次性覆盖文件读写、列桶/建桶/删桶和 CORS 策略）；仅管理单桶文件可选 Object Read & Write。":
    "Choose Admin Read & Write to cover objects, bucket management, and CORS in one key; use Object Read & Write only for single-bucket file access.",
  "Cloudflare API Token（可选，同账号共用）": "Cloudflare API Token (optional, shared per account)",
  "已保存，留空保持不变": "Saved — leave blank to keep",
  "统一 Token：Account Analytics:Read + Workers R2 Storage:Edit + Zone:Read":
    "Single token: Account Analytics:Read + Workers R2 Storage:Edit + Zone:Read",
  "整个 Cloudflare 账号只需配置这 1 个 API Token：解锁用量趋势图、公开域名查询，并在 S3 密钥无 Admin 权限时自动回退管理 CORS。":
    "One API token per Cloudflare account unlocks usage charts, public domain lookup, and CORS fallback when your S3 key lacks Admin permission.",
  "可选：Account Analytics:Read + Workers R2 Storage:Edit（查自定义域名加 Zone:Read）":
    "Optional: Account Analytics:Read + Workers R2 Storage:Edit (add Zone:Read for custom domains)",
  "需要 Account ID 和 R2 S3 密钥（推荐 Admin Read & Write）；可选填 1 个统一 Cloudflare API Token 解锁用量与域名管理。":
    "You'll need your Account ID and R2 S3 keys (Admin Read & Write recommended), plus an optional unified Cloudflare API Token for analytics and domains.",
  "R2 S3 密钥": "R2 S3 keys",
  "已配置": "Configured",
  "未配置": "Not set",
  "更换密钥": "Replace keys",
  "取消更换": "Cancel",
  "更换": "Replace",
  "配置": "Configure",
  "输入新的 Access Key ID": "Enter new Access Key ID",
  "输入新的 Secret": "Enter new Secret",
  "公开域名与 CORS 在左侧存储桶菜单中按桶独立配置。":
    "Public domains and CORS are configured per bucket from the sidebar bucket menu.",
  "高级选项：仅限单个存储桶": "Advanced: restrict to a single bucket",
  "当前桶公开域名": "Bucket public domain",
  "已保存该桶的公开域名": "Bucket public domain saved",
  "已清除该桶的公开域名": "Bucket public domain cleared",
  "仅作用于当前桶，分享链接、预览和复制 Markdown 时会使用该域名生成永久直链。":
    "Applies only to this bucket; used for permanent links in Share, Preview, and Copy Markdown.",
  "读取 Cloudflare 域名状态…": "Checking Cloudflare domains…",
  "未自动检测到 Cloudflare 域名（仍可在上方手动填写）：":
    "Could not auto-detect Cloudflare domains (you can still enter one above):",
  "上方状态从 Cloudflare 只读同步，选用后仅保存在本机，不会改动 Cloudflare 配置。":
    "Domain status is read-only from Cloudflare; selecting one saves it locally without modifying Cloudflare.",
  "已上传 {name}": "Uploaded {name}",
  "已上传 {count} 个文件": "Uploaded {count} files",
  "已完成 {count} 个文件上传": "Uploaded {count} files",
  "公开访问": "Public access…",
  "公开访问 · {bucket}": "Public access · {bucket}",
  "已设为这个连接的公开域名": "Set as this connection's public domain",
  "已开启": "Enabled",
  "未开启": "Disabled",
  "用这个域名": "Use this domain",
  "r2.dev 是开发用域名，有速率限制，不建议生产使用。":
    "r2.dev is a development domain with rate limits; not recommended for production.",
  "自定义域名": "Custom domains",
  "这个桶还没有绑定自定义域名。": "This bucket has no custom domain yet.",
  "未生效": "Inactive",
  "公开访问是桶级别的；这里只读取状态，不会改动 Cloudflare 配置。":
    "Public access is bucket-wide; this only reads the state and never changes Cloudflare settings.",
  "需要在连接里配置带 R2:Read 权限的 Cloudflare API Token。":
    "Configure a Cloudflare API Token with R2:Read on the connection.",
  "清除": "Clear",
  "当前存储": "Current storage",
  "已开启 r2.dev": "r2.dev enabled",
  "已关闭 r2.dev": "r2.dev disabled",
  "当前直链": "Active",
  "设为直链": "Use",
  "绑定域名": "Add domain",
  "绑定": "Bind",
  "解绑": "Remove",
  "已绑定域名 {domain}": "Bound {domain}",
  "已解绑域名 {domain}": "Removed {domain}",
  "将在 Cloudflare 自动添加 DNS 记录并签发 HTTPS 证书。":
    "Cloudflare will automatically create the DNS record and SSL certificate.",
  "手动指定公开直链": "Manual public URL override",
  "正在上传剪贴板中的 {count} 个文件": "Uploading {count} pasted file(s)",
  "松手即可上传到 {target}": "Drop to upload to {target}",
  "支持多文件与整个文件夹直接拖入": "Supports multiple files and entire folders",
  "根目录": "root folder",
  "拖入文件、按 ⌘V 粘贴上传，或点右上角上传。": "Drop files, press ⌘V to paste, or use Upload above.",
  "列表": "List",
  "网格": "Grid",
  "文件夹": "Folder",
  "图片与媒体": "Media",
  "视图切换": "View mode",
  "选择": "Select",
  "下载 {count} 个文件": "Download {count} files",
  "分享 {count} 个文件": "Share {count} files",
  "移动到": "Move to…",
  "复制到": "Copy to…",
  "删除 {count} 个文件": "Delete {count} files",
  "本地缩略图缓存": "Local thumbnail cache",
  "网格图片会先压缩为最大 256px 缩略图并使用主密码密钥加密落盘；删除、覆盖、移动或远端失效时自动清理，超过 {days} 天或 {limit} 自动淘汰。":
    "Grid images are scaled to 256px thumbnails and sealed with your vault key. Automatically cleaned on delete, overwrite, move, or remote removal, and evicted after {days} days or {limit}.",
  "清理缓存": "Clear cache",
  "{count} 张缩略图 · {used} / {max}": "{count} thumbnails · {used} / {max}",
  "上限 {entries} 张": "Up to {entries}",
  "已清理 {count} 张缩略图缓存（释放 {size}）":
    "Cleared {count} cached thumbnails ({size} freed)",
  "缩略图缓存已是空的": "Thumbnail cache is already empty",
  "设置别名": "Set alias…",
  "设置桶别名": "Set bucket alias",
  "真实桶名": "Bucket name",
  "本地别名": "Local alias",
  "仅用于本地界面展示，不会修改 R2 真实桶名、外链路径或访问权限。留空保存即可恢复原名。":
    "Used only for local display; never changes your R2 bucket name, public links, or permissions. Leave blank to restore the original name.",
  "恢复原名": "Reset",
  "已设置桶别名": "Bucket alias saved",
  "已恢复默认桶名": "Bucket alias cleared",
  "上一个文件": "Previous file",
  "上一个文件 (←)": "Previous file (←)",
  "下一个文件": "Next file",
  "下一个文件 (→)": "Next file (→)",
  "使用 Touch ID 解锁": "Unlock with Touch ID",
  "从加密备份恢复": "Restore from encrypted backup",
  "从加密备份恢复…": "Restore from encrypted backup…",
  "导入之前导出的加密备份文件，并输入原主密码。":
    "Import a previously exported encrypted backup and enter its master password.",
  "输入主密码或使用 Touch ID 解锁。":
    "Enter your master password or use Touch ID to unlock.",
  "备份文件": "Backup file",
  "点击选择 linkr2-vault-backup.json": "Choose linkr2-vault-backup.json",
  "选择文件": "Choose file",
  "备份文件主密码": "Backup master password",
  "验证并恢复": "Verify & restore",
  "改为从头设置": "Start fresh instead",
  "备份文件过大。": "Backup file is too large.",
  "读取备份文件失败。": "Failed to read backup file.",
  "先选择一个加密备份文件（.json）。": "Select an encrypted backup file (.json) first.",
  "请输入该备份文件对应的主密码。": "Enter the master password for that backup.",
  "快捷操作": "Quick actions",
  "上传剪贴板（快捷图床）": "Upload clipboard (Quick Upload)",
  "快捷图床与剪贴板上传": "Quick Image Host & Clipboard Upload",
  "通过全局快捷键或菜单栏图标一键上传剪贴板截图/文件，可选去 EXIF、缩放与转码并自动写入外链。":
    "Upload clipboard screenshots or files via global hotkey or menu bar tray, with optional EXIF strip, resize, transcoding, and auto-copied links.",
  "立即上传剪贴板": "Upload clipboard now",
  "保存图床配置": "Save quick upload",
  "快捷图床设置已保存": "Quick upload settings saved",
  "启用快捷图床": "Enable quick upload",
  "上传前抹除照片 EXIF / GPS 元数据": "Strip photo EXIF / GPS metadata before upload",
  "启用全局快捷键": "Enable global shortcut",
  "目标连接": "Target connection",
  "选择 R2 连接": "Select connection",
  "目标存储桶": "Target bucket",
  "选择目标桶": "Select bucket",
  "例如 images": "e.g. images",
  "固定前缀目录": "Prefix folder",
  "对象路径模板": "Object path template",
  "示例：{path}": "Example: {path}",
  "图片输出格式": "Image output format",
  "保持原格式": "Original format",
  "无损 WebP": "Lossless WebP",
  "JPEG 压缩": "JPEG compressed",
  "复制链接格式": "Copied link format",
  "纯直链 URL": "Plain URL",
  "最大宽度（像素，0 为不缩放）": "Max width (px, 0 = original)",
  "全局快捷键": "Global shortcut",
  "JPEG 压缩质量（50–95）": "JPEG quality (50–95)",
  "本次会话最近快捷上传（最多保留 20 条）": "Recent quick uploads this session (up to 20)",
  "已上传 {key} 并复制链接": "Uploaded {key} and copied link",
  "已上传 {count} 个文件并复制链接": "Uploaded {count} files and copied links",
  "已复制链接": "Link copied",
  "复制链接失败": "Failed to copy link",
  "桌面安全与备份": "Desktop Security & Backup",
  "管理 Touch ID 解锁、修改主密码，以及导出、校验或恢复端到端加密的本地备份。":
    "Manage Touch ID unlock, change your master password, and export, verify, or restore encrypted local backups.",
  "Touch ID 解锁": "Touch ID unlock",
  "已开启，解锁密匙受 macOS 钥匙串保护（仅本机可用）":
    "Enabled; unlock key is stored in macOS Login Keychain on this device only",
  "开启后可在锁屏界面使用指纹快速解锁，仍保留主密码兜底":
    "Unlock quickly with Touch ID while keeping your master password as fallback",
  "开启 Touch ID": "Enable Touch ID",
  "验证当前主密码": "Verify current master password",
  "验证并绑定指纹": "Verify & enable",
  "已启用 Touch ID 解锁": "Touch ID unlock enabled",
  "已关闭 Touch ID 解锁": "Touch ID unlock disabled",
  "修改主密码": "Change master password",
  "使用新密钥原子重加密所有 R2 凭据与 API Token":
    "Atomically re-encrypt all R2 credentials and API tokens with a new key",
  "当前主密码": "Current master password",
  "新主密码（≥8 位）": "New password (≥8 chars)",
  "确认新主密码": "Confirm new password",
  "新主密码至少 8 位。": "New password must be at least 8 characters.",
  "确认修改": "Update password",
  "主密码已更新，全部连接凭据已重新加密":
    "Master password updated and all credentials re-encrypted",
  "加密备份与恢复": "Encrypted backup & restore",
  "导出带 SHA-256 完整性摘要的加密 JSON 备份；所有密钥仍保持密文态":
    "Export an integrity-checked encrypted JSON backup; secrets remain encrypted",
  "导出加密备份": "Export backup",
  "校验备份": "Verify backup",
  "导入恢复": "Restore backup",
  "已导出加密备份": "Encrypted backup exported",
  "点击选择备份 JSON 文件": "Choose backup JSON file",
  "先选择备份文件。": "Select a backup file first.",
  "当前主密码确认": "Confirm current password",
  "恢复前请输入当前主密码确认。": "Enter your current password before restoring.",
  "开始校验": "Verify",
  "确认恢复（将保留旧库快照）": "Restore backup (keeps snapshot)",
  "校验成功：{count} 个连接（格式 {format}）":
    "Backup verified: {count} connections ({format})",
  "备份校验通过，包含 {count} 个连接": "Backup verified ({count} connections)",
  "已从加密备份恢复": "Restored from encrypted backup",
  "收起": "Collapse",
  "复制": "Copy",
  "偏好设置 (⌘,)": "Preferences (⌘,)",
  "通用与存储": "General & Storage",
  "快捷图床": "Quick Upload",
  "额度与策略": "Quota & Rules",
  "安全与备份": "Security & Backup",
  "偏好分类": "Preference sections",
  "按模块配置桌面端外观、快捷图床、额度拦截策略与安全备份。":
    "Configure appearance, quick image host, quota guardrails, and security.",
  "外观与默认视图": "Appearance & Default View",
  "配置应用主题、界面语言以及进入存储桶时的默认展示方式。":
    "Configure theme, interface language, and default bucket view.",
  "系统": "System",
  "语言": "Language",
  "默认文件视图": "Default view",
  "关于 LinkR2": "About LinkR2",
  "本地优先的 Cloudflare R2 桌面控制台 · 版本 v0.1.1 · 单 Rust 后端":
    "Local-first Cloudflare R2 desktop console · v0.1.1 · Single Rust backend",
  "桶内用量": "Bucket usage",
  "返回文件": "Back to files",
  "存储桶视图": "Bucket view",
  "用量": "Usage",
  "{count} 个对象": "{count} objects",
  "正在读取当前桶用量…": "Loading bucket usage…",
  "暂无用量数据": "No usage data",
  "查看用量趋势": "View trends",
  "数据来源：Cloudflare Analytics": "Source: Cloudflare Analytics",
  "数据来源：本地扫描与操作账本": "Source: Local bucket scan & ledger",
  "额度与 Analytics 设置": "Quota & Analytics settings",
  "刷新用量": "Refresh usage",
  "配额 {limit} GB（{pct}%）": "Quota {limit} GB ({pct}%)",
  "对象数量": "Objects",
  "当前桶内对象总数": "Total objects in bucket",
  "账号限额 {limit}": "Account limit {limit}",
  "快捷图床设置": "Quick upload settings",
  "主窗口": "Main window",
  "应用已锁定": "App is locked",
  "解锁后可直接拖放图片到这里上传到 R2":
    "Unlock to drag and drop images here straight to R2.",
  "打开主窗口解锁": "Unlock in main window",
  "目标：{bucket}": "Target: {bucket}",
  "请在快捷图床设置中选择存储桶": "Select a target bucket in Quick Upload settings",
  "正在上传 {name}…": "Uploading {name}…",
  "拖放图片或文件到此处": "Drop images or files here",
  "或点击选择文件 · 自动复制外链": "Or click to browse · copies link automatically",
  "上传剪贴板内容 (⌘⇧U)": "Upload clipboard (⌘⇧U)",
  "最近上传": "Recent uploads",
  "已上传并复制外链": "Uploaded and copied link",
  "已上传 {count} 个文件并复制外链": "Uploaded {count} files and copied links",
  "重命名": "Rename",
  "打包下载": "Archive",
  "跟随系统或手动切换浅色、深色外观。":
    "Follow system appearance or switch manually between light and dark.",
  "切换界面显示语言，立即生效。": "Switch interface display language immediately.",
  "打开存储桶时默认使用的文件展示模式。": "Default file layout when opening a bucket.",
  "保存后立即同步全局快捷键与默认上传目标。":
    "Saving immediately updates the global shortcut and default upload target.",
  "最近快捷上传": "Recent quick uploads",
  "同步用量": "Sync usage",
  "写入与列表": "Writes & lists",
  "读取与下载": "Reads & downloads",
  "剩余 {value}": "{value} remaining",
  "计费均值 {avg}": "Billing avg {avg}",
  "{count} 个桶": "{count} buckets",
  "统计周期：{period}": "Period: {period}",
  "账号下连接": "Connections in this account",
  "已配置 Analytics": "Analytics connected",
  "仅本地统计": "Local stats only",
  "固定桶：{bucket}": "Pinned bucket: {bucket}",
  "全部桶（{count} 个）": "All buckets ({count})",
  "最新存储": "Latest storage",
  "周期峰值": "Period peak",
  "周期均值": "Period average",
  "区间变化": "Range change",
  "Class A 总计": "Class A total",
  "Class B 总计": "Class B total",
  "总操作数": "Total operations",
  "峰值小时": "Peak hour",
  "峰值速率": "Peak rate",
  "最新对象数": "Latest objects",
  "上传流量": "Upload traffic",
  "下载流量": "Download traffic",
  "总流量": "Total traffic",
  "默认桶": "Pinned",
  "尚未发现存储桶，或可在连接设置中指定默认桶。":
    "No buckets discovered yet, or pin a default bucket in connection settings.",
  "刚刚同步": "Synced just now",
  "{min} 分钟前同步": "Last synced {min} min ago",
  "{hr} 小时前同步": "Last synced {hr} hr ago",
  "已用 {percent}%": "{percent}% used",
  "每月重置": "resets monthly",
  "账号列表": "Accounts",
  "来源：Cloudflare Analytics": "Source: Cloudflare Analytics",
  "外观与语言": "Appearance & language",
  "字体": "Fonts",
  "界面字体": "Interface font",
  "等宽字体": "Monospaced font",
  "系统默认": "System default",
  "宋体 / Georgia": "Georgia / Songti",
  "恢复默认字体": "Reset fonts",
  "字体预览": "Font preview",
  "内置字体": "Built-in fonts",
  "系统字体": "System fonts",
  "搜索字体": "Search fonts",
  "正在准备字体预览…": "Preparing font previews…",
  "暂无可用的系统字体": "No system fonts available",
  "没有匹配的字体": "No matching fonts",
  "无法读取系统字体。": "Could not load system fonts.",
  "云海 Cloudscape 01.jpg": "Cloudscape 01.jpg",
  "菜单和文件名使用界面字体，链接、对象键和代码使用等宽字体。":
    "Menus and filenames use the interface font. Links, object keys and code use the monospaced font.",
  "配置应用主题与界面显示语言。": "Configure app theme and display language.",
  "来源：本地扫描 + 账本": "Source: Local scan + ledger",
  "本地扫描 + 账本": "Local scan + ledger",
  "来源：Cloudflare Analytics / 本地": "Source: Cloudflare Analytics / Local",
  "创建于": "Created",
  "历史趋势": "Historical trends",
  "存储容量变化与 Class A / Class B 请求趋势":
    "Storage growth alongside Class A & Class B request volume",
  "最近 7 天": "7d",
  "最近 14 天": "14d",
  "存储容量变化": "Storage capacity",
  "最新": "Latest",
  "峰值": "Peak",
  "Class A 请求趋势": "Class A requests",
  "Class B 请求趋势": "Class B requests",
  "日均 {value}": "Avg {value}/day",
  "账号详情": "Accounts",
  "缓存与清理": "Cache & cleanup",
  "清理本地缓存不会影响 R2 云端文件，但下次浏览网格视图时需要重新生成缩略图。":
    "Clearing local cache does not affect files in R2, but grid thumbnails will be regenerated on next view.",
  "解锁方式": "Unlock method",
  "配置本机快捷解锁方式，不改变底层主密码加密机制。":
    "Configure local quick-unlock options without changing underlying master-password encryption.",
  "敏感安全操作": "Sensitive security actions",
  "以下操作涉及主密码重加密或覆盖本机加密凭据，请谨慎执行并提前做好备份。":
    "These actions re-encrypt or overwrite local credentials. Proceed carefully and keep a backup.",
  "控制菜单栏、快捷键和插件的快捷上传。关闭后仍可在本地空间手动上传、发布和归档。":
    "Control quick uploads from the menu bar, shortcut and extension. Manual uploads, publishing and archiving remain available in local spaces.",
  "自动剥离拍摄设备、时间与地理位置等敏感元数据。":
    "Automatically remove camera, timestamp, and GPS metadata before uploading.",
  "在任意应用中按下快捷键即可直接上传当前剪贴板内容。":
    "Press the shortcut from any app to upload your current clipboard.",
  "文件名不能包含 /。": "Filename cannot contain /.",
  "已重命名为 {name}": "Renamed to {name}",
  "已移动到 {folder}/": "Moved to {folder}/",
  "已移动 {count} 个文件到 {folder}/": "Moved {count} files to {folder}/",
  "移动失败，请重试。": "Move failed. Please try again.",
  "当前目录已存在同名文件。": "A file with this name already exists here.",
  "有文件正在移入该文件夹，请稍后再试。":
    "Files are currently moving into this folder. Please wait.",
  "正在移动 {count} 个文件到 {folder}/…": "Moving {count} files to {folder}/…",
  "移动到…": "Move to…",
  "筛选或搜索…": "Filter or search…",
  "按前缀搜索 “{q}”": "Prefix search “{q}”",
  "全桶递归搜索 “{q}”": "Search whole bucket for “{q}”",
  "前往 Cloudflare 创建": "Create in Cloudflare",
  "检测到 {count} 个连接异常，部分数据未能加载":
    "{count} connection error(s) detected; some data could not be loaded",
  "检查连接": "Inspect connection",
  "尚未配置 Cloudflare API Token": "Cloudflare API Token not configured",
  "配置包含 Account Analytics: Read 权限的 Cloudflare API Token 后，即可查看存储量、对象数与趋势图表。":
    "Configure a Cloudflare API Token with Account Analytics: Read to view storage, object counts, and trend charts.",
  "配置 API Token": "Configure API Token",
  "暂未获取到 Cloudflare R2 统计数据": "No Cloudflare R2 analytics data yet",
  "新创建的存储桶或令牌可能需要数分钟生效，或请确认令牌已授予 Account Analytics: Read 权限。":
    "Newly created buckets or tokens can take a few minutes to populate. Also verify the token has Account Analytics: Read.",
  "检查 API Token": "Check API Token",
  "检测到 {count} 个账号同步失败": "Failed to sync {count} account(s)",
  "当前仅显示本地估算数据。配置 Cloudflare API Token 后可同步官方存储量、Class A/B 请求数与历史趋势。":
    "Showing local estimates only. Configure a Cloudflare API Token to sync official storage, Class A/B counts, and historical trends.",
  "配置包含 Account Analytics: Read 权限的 Cloudflare API Token 后，即可查看最近 7 / 14 / 30 天的存储容量和请求趋势。":
    "Configure a Cloudflare API Token with Account Analytics: Read to view 7 / 14 / 30 day storage and request trends.",
  "无法获取历史趋势数据": "Could not load historical trends",
  "复制错误信息": "Copy error details",
  "无法加载监控数据": "Could not load metrics",
  "无法加载概览数据": "Could not load overview",
  "无法加载操作记录": "Could not load activity log",
  "无法读取目录内容": "Could not load directory",
  "无法获取存储桶用量": "Could not load bucket usage",
  "无法预览该文件": "Could not preview this file",
  "无法解析文档": "Could not parse document",
  "无法解析表格": "Could not parse spreadsheet",
  "无法解析压缩包": "Could not parse archive",
  "所选时间范围内暂无 R2 活动数据": "No R2 activity in this period",
  "新创建的存储桶或刚产生的请求在 Cloudflare 侧可能有短暂延迟，稍后刷新即可查看。":
    "Newly created buckets or recent requests may take a short time to appear in Cloudflare Analytics.",
  "请填写 Cloudflare API Token。": "Please enter a Cloudflare API Token.",
  "需包含 Workers R2 Storage 与 Account Analytics 权限。":
    "Requires Workers R2 Storage and Account Analytics permissions.",
  "同时由此 Token 自动派生并更新 R2 S3 密钥":
    "Also derive and update R2 S3 keys from this token",
  "认证方式": "Auth mode",
  "单 Token（推荐）": "Single Token (Recommended)",
  "手动 S3 密钥": "Manual S3 Keys",
  "粘贴 Cloudflare API Token（账户或用户令牌均可）":
    "Paste Cloudflare API Token (Account or User token)",
  "保存时会自动验证并派生 R2 S3 密钥，一个令牌同时覆盖文件管理、用量趋势与公开域名。所需权限：Workers R2 Storage: Edit（必需）、Account Analytics: Read（推荐）。":
    "Automatically verifies the token and derives R2 S3 keys on save, covering files, usage trends, and public domains with one token. Permissions: Workers R2 Storage: Edit (required), Account Analytics: Read (recommended).",
  "用量需要 Account Analytics Read，账期需要 Billing Read，域名与 CORS 需要 Workers R2 Storage 权限。":
    "Use Account Analytics Read for usage, Billing Read for billing dates and Workers R2 Storage for domains and CORS.",
  "单 Token 模式（推荐）": "Single Token mode (Recommended)",
  "为目标账号选择 Workers R2 Storage Edit、Account Analytics Read 和 Billing Read。":
    "Select Workers R2 Storage Edit, Account Analytics Read and Billing Read for the target account.",
  "如需独立 S3 密钥，前往 R2 → Manage R2 API Tokens 创建并复制 Access Key ID 与 Secret。":
    "If you prefer separate S3 keys, create them under R2 → Manage R2 API Tokens and copy Access Key ID and Secret.",
  "Account ID 与单个 Cloudflare API Token": "Account ID & single Cloudflare API Token",
  "选择目标账号。模板已预选 Workers R2 Storage Edit、Account Analytics Read 和 Billing Read，用于管理文件、查看用量和同步账期。":
    "Select the target account. The template includes Workers R2 Storage Edit, Account Analytics Read and Billing Read for files, usage and billing dates.",
  "兼容传统 R2 S3 密钥": "Legacy R2 S3 keys supported",
  "如果已有独立的 Access Key ID 与 Secret，添加连接时也可随时切换到「手动 S3 密钥」模式。":
    "If you already have separate Access Key ID and Secret keys, you can switch to Manual S3 Keys mode anytime.",
  "生命周期与分片": "Lifecycle & Multipart",
  "生命周期与分片 · {bucket}": "Lifecycle & Multipart · {bucket}",
  "未完成分片清理": "Incomplete Multipart",
  "生命周期规则": "Lifecycle Rules",
  "存储桶维护": "Bucket maintenance",
  "上传中断产生的残留分片不会显示在文件列表里，但仍会占用存储额度。":
    "Aborted or interrupted multipart uploads are hidden from normal listings but still count toward storage.",
  "重新扫描": "Rescan",
  "清理列表中的 {count} 项": "Clear {count} listed uploads",
  "确认中止这 {count} 项上传": "Confirm aborting {count} uploads",
  "分片列表不完整，请重新扫描。": "Incomplete multipart listing. Scan again.",
  "分片列表分页标记无效，请重新扫描。": "Invalid multipart cursor. Scan again.",
  "没有残留的未完成分片": "No incomplete multipart uploads",
  "也可以在「生命周期规则」中添加 7 天自动清理未完成分片的规则。":
    "You can also add a 7-day auto-abort rule under Lifecycle Rules.",
  "已中止未完成分片 {key}": "Aborted multipart upload {key}",
  "已清理全部 {count} 个未完成分片": "Aborted all {count} incomplete uploads",
  "已清理 {ok} 个分片，{fail} 个失败": "Aborted {ok} uploads, {fail} failed",
  "中止": "Abort",
  "规则名称，例如 expire-tmp": "Rule ID, e.g. expire-tmp",
  "规则名称": "Rule ID",
  "已启用": "Enabled",
  "已暂停": "Paused",
  "路径前缀（留空=整桶）": "Prefix (empty = all)",
  "自动删除（天）": "Delete after (days)",
  "清理分片（天）": "Abort multipart (days)",
  "转低频存储（天）": "Move to IA (days)",
  "保存生命周期规则": "Save lifecycle rules",
  "已保存生命周期规则": "Lifecycle rules saved",
  "需要配置 Cloudflare API Token": "Cloudflare API Token required",
  "生命周期规则通过 Cloudflare R2 管理接口读写，请在连接设置中配置包含 Workers R2 Storage: Edit 权限的 API Token。":
    "Lifecycle rules use the Cloudflare R2 API. Configure an API Token with Workers R2 Storage: Edit in connection settings.",
  "快捷模板：": "Presets:",
  "7 天清理分片": "Abort multipart (7d)",
  "tmp/ 30 天过期": "Expire tmp/ (30d)",
  "30 天转低频存储": "Transition to IA (30d)",
  "暂无生命周期规则": "No lifecycle rules",
  "点击上方快捷模板或新增规则，设置自动清理未完成分片或对象过期策略。":
    "Use a preset above to auto-abort incomplete multipart uploads or expire temporary objects.",
  "编辑响应头与元数据": "Edit headers & metadata",
  "编辑元数据": "Edit metadata",
  "已更新对象响应头与元数据": "Updated object headers & metadata",
  "1 年不可变": "1y immutable",
  "1 天缓存": "1d cache",
  "不缓存": "No cache",
  "添加": "Add",
  "暂无自定义元数据。": "No custom metadata.",
  "元数据键名": "Metadata key",
  "元数据值": "Metadata value",
  "通过 S3 原地 CopyObject (REPLACE) 更新响应头，无需重新上传文件内容。":
    "Updates headers in-place via S3 CopyObject (REPLACE) without re-uploading file contents.",
  "已预选 Billing Read，用于同步账期。":
    "Billing Read is preselected to sync billing dates.",
  "已预选 R2、Analytics、Billing Read、Zone 和 DNS 权限。保存后自动生成 S3 密钥。":
    "R2, Analytics, Billing Read, Zone and DNS are preselected. S3 keys are derived on save.",
  "单 Token 自动派生 S3 密钥": "Auto-derive S3 keys from one token",
  "打开 Cloudflare，确认目标账号和预选权限（含 Billing Read）。":
    "Open Cloudflare and check the target account and preselected permissions, including Billing Read.",
  "直接点击 Continue to summary → Create Token 生成并复制令牌。":
    "Click Continue to summary → Create Token, then copy the generated token.",
  "回到连接设置粘贴该 API Token，LinkR2 会自动派生并更新 S3 密钥。":
    "Paste the API Token in connection settings; LinkR2 derives and updates S3 keys automatically.",
  "Billing Read 仅用于读取账期，文件操作无需此权限。":
    "LinkR2 uses Billing Read only for billing dates. File operations work without it.",
  "修复连接": "Fix connection",
  "操作记录": "Activity",
  "查看全部": "View all",
  "全部": "All",
  "全部类型": "All types",
  "今天": "Today",
  "昨天": "Yesterday",
  "刚刚": "Just now",
  "全部成功": "All succeeded",
  "最近 {count} 条操作": "Latest {count} operations",
  "更早": "Earlier",
  "共 {count} 条记录": "{count} operations",
  "显示 {shown} / {total} 条": "Showing {shown} of {total}",
  "{count} 条失败": "{count} failed",
  "{count} 条": "{count}",
  "按状态筛选": "Filter by status",
  "按连接筛选": "Filter by connection",
  "按操作类型筛选": "Filter by operation type",
  "搜索文件、桶或错误信息…": "Search files, buckets, or errors…",
  "搜索操作记录": "Search activity log",
  "清空搜索": "Clear search",
  "重置筛选": "Reset filters",
  "没有符合筛选条件的记录": "No matching operations",
  "打开所在位置": "Open location",
  "本地日志最多展示最近 200 条操作记录。": "Local log shows up to the latest 200 operations.",
  "图例说明": "Legend",
  "操作色系": "Categories",
  "新增": "Create",
  "导出": "Export",
  "整理": "Organize",
  "上传 / 新建文件夹": "Upload / New folder",
  "下载 / 打包下载": "Download / Archive",
  "重命名 / 复制 / 移动": "Rename / Copy / Move",
  "删除对象或目录": "Delete object or folder",
  "对象路径": "Target",
  "时间": "Time",
  "完整路径": "Full path",
  "所属连接": "Connection",
  "精确时间": "Timestamp",
  "固定在最前": "Pin popover on top",
  "取消固定": "Unpin popover",
  "上传剪贴板": "Upload clipboard",
  "点击外部自动收起": "Clicks outside dismiss",
  "已固定置顶 · 可跨窗口拖放": "Pinned on top · Drop files anytime",
  "错误信息": "Error message",
  "已复制路径": "Path copied",
  "点击任意行可展开完整路径与详情": "Click any row to inspect full path & details",
  "配置应用主题与界面显示语言，切换后立即生效。":
    "Configure appearance theme and display language; changes apply immediately.",
  "清理本地缓存不会影响 R2 云端文件，下次浏览网格视图时按需重新生成。":
    "Clearing local cache never touches R2 objects; thumbnails regenerate on demand in grid view.",
  "加密落盘 · 自动保留 {days} 天": "Encrypted on disk · retained up to {days} days",
  "本地优先的 Cloudflare R2 桌面控制台，所有密钥仅在设备本地加密存储。":
    "Local-first Cloudflare R2 desktop console. All credentials stay encrypted on this device.",
  "单 Rust 后端 · 本地加密保险库": "Single Rust backend · local encrypted vault",
  "通过全局快捷键或菜单栏图标一键上传剪贴板截图/文件，自动写入外链。":
    "Upload clipboard screenshots or files via global shortcut or menu bar and copy the link automatically.",
  "可直接测试当前剪贴板内容上传并复制链接。":
    "Test uploading your current clipboard content and copy the generated link.",
  "目标与路径": "Destination & Path",
  "配置快捷上传的默认连接、存储桶与对象命名模板。":
    "Choose the default connection, target bucket, and object naming template.",
  "路径预览": "Preview path",
  "图片处理与外链": "Image Processing & Links",
  "控制转码格式、压缩质量、尺寸缩放及自动复制到剪贴板的链接格式。":
    "Configure output format, compression quality, max width, and copied link format.",
  "导出或校验带 SHA-256 完整性摘要的加密 JSON 备份，所有凭据始终保持密文态。":
    "Export or verify SHA-256 checksummed encrypted JSON backups; all secrets remain encrypted.",
  "将全部连接凭据与配置打包为本地加密 JSON 文件，便于换机或容灾备份。":
    "Package all connection credentials and settings into an encrypted JSON file for migration or backup.",
  "校验或导入恢复": "Verify or Restore",
  "校验备份完整性与连接数，或从已有加密备份覆盖恢复（恢复前自动保留旧库快照）。":
    "Check backup integrity and connection count, or restore from an existing backup (a snapshot of the current vault is saved automatically).",
  "主密码与重加密": "Master Password & Re-encryption",
  "修改主密码将使用新密钥原子重加密本机全部 R2 凭据与 API Token，操作前建议先导出备份。":
    "Changing the master password atomically re-encrypts all stored R2 keys and API tokens. Export a backup first.",
  "拦截范围与触发指标": "Blocked Actions & Metrics",
  "决定触发硬上限后要拦截的操作类型，以及纳入统计的用量维度。":
    "Choose which operations are blocked at the hard cap and which usage metrics trigger it.",
  "保护规则与兜底": "Thresholds & Fallback",
  "调整预警线、提前止损比例，以及用量数据不可用时的默认行为。":
    "Adjust warning and early-block percentages plus behavior when usage cannot be confirmed.",
  "以下为 R2 平台侧计费与规则边界说明。":
    "Platform-level Cloudflare R2 billing and enforcement boundaries.",
});

Object.assign(EN, {
  "多个源文件会写到同一目标，已阻止本次操作：{details}":
    "Several source files would write to the same target; this operation was blocked: {details}",
  "{count} 个文件的目标副本已创建，但删除源文件失败，源文件已保留。":
    "{count} target copies were created, but the source files could not be deleted and were kept.",
});

Object.assign(EN, {
  "手动指定当前连接与存储桶。": "Manual: use the current connection and bucket.",
  "没有可用的连接。": "No connection is available.",
  "没有可用的上传目标：请先为连接设置 Bucket。":
    "No upload target: set a Bucket on a connection first.",
  "没有可用的上传目标：候选连接状态异常或未设置 Bucket。":
    "No upload target: candidate connections are unhealthy or have no Bucket.",
  "无法校验上传目标：{message}": "Couldn't validate the upload target: {message}",
  "未知错误": "Unknown error",
  "上传目标已不可用：{reason}": "The upload target is no longer available: {reason}",
  "额度校验未通过。": "The quota check did not pass.",
  "已取消上传。": "Upload canceled.",
  "切换上传目标？": "Switch upload target?",
  "继续上传": "Continue upload",
  "本次上传的目标与当前浏览位置不同。确认后才会检查同名文件并开始写入。":
    "This upload targets a different location from the current view. Conflicts are checked and writing starts only after you confirm.",
  "目录": "Folder",
  "原因": "Reason",
  "文件的相对目录会保留。取消后不会写入任何对象。":
    "Relative folders are preserved. Cancelling writes no objects.",
});

Object.assign(EN, {
  "目标连接": "Target connection",
});

Object.assign(EN, {
  "上传中断": "Upload interrupted",
  "未能上传": "Couldn't upload",
  "未能上传 {name}": "Couldn't upload {name}",
  "{name} · 网络连接已断开": "{name} · Network connection lost",
  "{name} · 请重新选择文件后上传": "{name} · Select the file again to upload",
  "请重新选择文件后上传。": "Select the file again to upload.",
  "请检查连接后重试。": "Check your connection and try again.",
  "目标": "Target",
  "正在重试…": "Retrying…",
  "回到上传列表": "Back to upload list",
  "{total} 个文件中有 {failed} 个未上传": "{failed} of {total} files were not uploaded",
  "失败文件保留在上传列表中，可逐项重试。":
    "Failed files remain in the upload list and can be retried individually.",
  "查看失败项": "View failed items",
  "任务已失效": "Task unavailable",
  "任务已失效，请重新选择文件后上传。":
    "Task unavailable. Select the file and upload it again.",
  "错误码": "Error code",
  "查看详情": "View details",
  "收起详情": "Hide details",
  "通知": "Notifications",
  "关闭通知": "Close notification",
  "网络连接已断开": "Network connection lost",
  "上传未完成": "Upload not completed",
  "请输入账户 ID 或完整的 Endpoint 地址。":
    "Enter the account ID or the full Endpoint address.",
  "请输入 Cloudflare API Token。": "Enter the Cloudflare API Token.",
  "请输入 Access Key ID。": "Enter the Access Key ID.",
  "请输入 Secret Access Key。": "Enter the Secret Access Key.",
  "连接超时": "Connection timed out",
  "无法连接": "Couldn't connect",
  "无法保存连接": "Couldn't save the connection",
  "请检查网络和 Endpoint 地址后重试。":
    "Check your network and the Endpoint address, then try again.",
  "请检查连接信息后重试。": "Check the connection details and try again.",
  "未复制": "Not copied",
  "已复制，未能确认原文件是否已删除":
    "Copied; couldn't confirm whether the original was deleted",
  "源目录": "Source folder",
  "移动结果": "Move results",
  "复制结果": "Copy results",
  "已移动 {done} 个文件，另有 {failed} 个未完成":
    "Moved {done} files; {failed} more didn't finish",
  "已复制 {done} 个文件，另有 {failed} 个未完成":
    "Copied {done} files; {failed} more didn't finish",
  "{copiedFail} 个未复制，{deleteFail} 个已复制但未能确认原文件是否已删除。":
    "{copiedFail} not copied; {deleteFail} copied but the original couldn't be confirmed deleted.",
  "{count} 个未复制。": "{count} not copied.",
  "{count} 个已复制，但未能确认原文件是否已删除。":
    "{count} copied, but the original couldn't be confirmed deleted.",
  "查看这 {count} 个文件": "View these {count} files",
});

Object.assign(EN, {
  "上传到": "Upload to",
  "选择上传位置": "Choose upload destination",
  "已设为默认上传位置": "Default upload destination updated",
  "仅本次上传": "Use for this upload",
  "仅本次": "this upload only",
  "目录选择方式": "Destination picker view",
  "快速选择": "Quick picks",
  "默认目录": "Default folder",
  "尚未配置默认位置": "No default destination configured",
  "主窗口当前目录": "Main window's current folder",
  "主窗口尚未打开文件目录": "The main window has no folder open",
  "最近使用": "Recently used",
  "暂无最近使用": "No recent destinations",
  "逐层浏览": "Browse folders",
  "返回上一级": "Go to parent folder",
  "先选择存储桶": "Select a bucket first",
  "加载目录中…": "Loading folders…",
  "此目录下没有子文件夹": "No subfolders here",
  "仅本次上传：只用于这一次上传；设为默认才会更改全局快捷键的上传目标。":
    "This upload only. Only Set as default changes the global shortcut's upload target.",
  "仅本次使用；设为默认才会更改全局快捷键目标。":
    "Use once; Set as default changes the global shortcut target.",
  "只用于这一次上传，不修改全局快捷键目标":
    "Use for this upload only; does not change the global shortcut target",
  "设为默认，将更改全局快捷键的上传目标":
    "Set as default; changes the global shortcut's upload target",
  "设为默认": "Set as default",
  "Chrome 图片采集插件": "Chrome image capture extension",
  "锁定时暂停采集，解锁后自动恢复。保存设置保留配对。重新配对、撤销、更改主密码或恢复备份后，旧配对码失效。":
    "Capture pauses while locked and resumes on unlock. Saving settings keeps the pairing. Re-pairing, revoking, changing the master password or restoring a backup invalidates the old code.",
  "复制新配对码": "Copy new pairing code",
  "撤销配对": "Revoke pairing",
  "已撤销插件配对": "Extension pairing revoked",
  "配对码已复制，请粘贴到 LinkR2 插件": "Pairing code copied. Paste it into the LinkR2 extension.",
  "请手动复制配对码，不要分享给他人": "Copy this code manually. Do not share it.",
  "配置快捷上传的默认连接、存储桶、默认目录与文件名规则。":
    "Configure the default connection, bucket, folder, and filename rule.",
  "留空表示根目录。托盘中的「上传到」可为单次上传临时切换这里。":
    "Leave empty for the bucket root. The tray's Upload to picker can override it for one upload.",
  "旧版路径模板（保留）": "Legacy path template (preserved)",
  "旧版模板把目录和文件名写在一起。为兼容旧上传会继续生效；清空此字段后保存，即改用独立的文件名规则。":
    "Legacy templates combine folders and filenames. They keep working for compatibility; clear this field and save to switch to the separate filename rule.",
  "文件名规则（清空旧版模板后生效）":
    "Filename rule (applies after clearing the legacy template)",
  "文件名规则": "Filename rule",
  "只写文件名，目录由上方默认目录或托盘「上传到」决定。":
    "Filename only; the folder comes from the default folder above or the tray's Upload to picker.",
  "文件名规则不能包含 /。": "The filename rule cannot contain /.",
});

Object.assign(EN, {
  "保留两份": "Keep both",
  "覆盖同名": "Overwrite existing",
  "目标目录已有同名文件": "The destination already has files with these names",
  "目标目录已有 {count} 个同名文件。选择处理方式后才会写入或删除任何文件。":
    "{count} file names already exist in the destination. Nothing will be written or deleted until you choose.",
  "“保留两份”会为同名文件生成新名称，并在写入前再次确认新名称可用。未显式覆盖的写入会附带条件保护；若检查后出现同名对象，写入会失败并保留源文件。":
    "Keep both gives same-named files a new suffix and confirms that name is free before writing. Writes you did not explicitly mark as overwrite use a destination condition; if an object with that name appears after the check, the write fails and the source is kept.",
  "目标位置": "Target",
  "未确认": "Unconfirmed",
  "未确认的项目未计入成功。请核对下列目标位置与两处列表，避免重复复制或再次删除。":
    "Unconfirmed items are not counted as successful. Check the target locations below and both folder listings so you don't copy or delete twice.",
  "移动未完成，请核对文件状态。": "The move did not complete. Check the file state before trying again.",
  "复制未完成，请核对文件状态。": "The copy did not complete. Check the file state before trying again.",
  "重命名未完成，请核对文件状态。": "The rename did not complete. Check the file state before trying again.",
});

Object.assign(EN, {
  "已移动到 {target}": "Moved to {target}",
  "待核对": "Needs review",
  "未执行": "Not started",
  "这一批请求已发出但连接中断，对象是否写入尚待核对，不会自动重试。":
    "This batch was sent but the connection dropped; whether the objects were written needs review. It will not be retried automatically.",
  "这些项目因前一批请求中断而未执行，不会自动重试。":
    "These items were not sent because an earlier batch was interrupted. They will not be retried automatically.",
});

Object.assign(EN, {
  "{count} 个请求中断，状态待核对。":
    "{count} request(s) interrupted; their state needs review.",
  "{count} 个未执行。": "{count} not started.",
  "文件会保留原名，放进这个目录；提交时会先检查同名文件，默认保留两份。":
    "Files keep their names in this folder. Same-named files are checked before submitting; Keep both is the default.",
});

Object.assign(EN, {
  "目标桶": "Target bucket",
  "查看账号额度": "View account quota",
  "当前账号已达到本地上传上限。文件尚未上传。":
    "This account has reached its local upload limit. No files were uploaded.",
  "当前账号已达到本地上传上限。本次重试未上传文件，请查看现有上传结果。":
    "This account has reached its local upload limit. This retry uploaded no files; check the existing per-file results.",
  "已切换为手动选择上传目标。上传始终使用当前连接与存储桶，不再按余量自动切换账号。":
    "Switched to manual upload targets. Uploads always use the current connection and bucket; LinkR2 no longer switches accounts based on headroom.",
  "上传始终使用当前连接、存储桶与目录；需要更换目标时，请先切换连接或存储桶。不会按余量自动切换到其他账号。":
    "Uploads always use the current connection, bucket, and folder. To change the target, switch connection or bucket first; LinkR2 never switches to another account based on headroom.",
  "限流等待，将于 {time} 重试（约 {seconds} 秒）":
    "Rate limited; retrying at {time} (about {seconds}s)",
});

Object.assign(EN, {
  "将在 Cloudflare 自动添加 DNS 记录并签发 HTTPS 证书；如果该主机名已有记录，会被替换。":
    "Cloudflare will add a DNS record and issue an HTTPS certificate. If this hostname already has a record, it will be replaced.",
  "这个主机名已经有 DNS 记录：{domain}":
    "This hostname already has DNS records: {domain}",
  "继续绑定会覆盖 Cloudflare 中的这些记录。如果它属于其他服务，请先修改子域名或到 Cloudflare DNS 删除记录。":
    "Continuing will overwrite these Cloudflare DNS records. If they belong to another service, change the subdomain or remove them in Cloudflare DNS first.",
  "仍然绑定": "Bind anyway",
});

Object.assign(EN, {
  "这个域名会被以下 Worker 路由优先接管：":
    "This hostname is intercepted by these Worker routes:",
  "Worker Routes 会先于 R2 自定义域名处理请求，访问可能返回 Worker 的 404。请到 Workers Routes 删除或缩小匹配该域名的路由。":
    "Worker Routes take precedence over an R2 custom domain on the same hostname, so requests may return the Worker's 404 page. Remove or narrow the matching route in Workers Routes.",
});

Object.assign(EN, {
  "用量需 Account Analytics Read，账期需 Billing Read":
    "Account Analytics Read for usage, Billing Read for dates",
});

Object.assign(EN, {
  "来源 → 目标": "Source → destination",
  "来源 Bucket": "Source bucket",
  "目标 Bucket": "Target bucket",
  "来源": "Source",
});

Object.assign(EN, {
  "先输入项目名称": "Enter a collection name first",
  "例如：Client A 交付": "e.g. Client A delivery",
  "说明": "Description",
  "已开启 R2 Collections 同步": "R2 Collections sync enabled",
  "已停用 R2 同步，远端清单不会被删除": "R2 sync disabled; the remote manifest was not deleted",
  "Collections 同步与显示": "Collections sync & display",
  "本机 Collections": "Local Collections",
  "默认保存在本机 Vault，零配置即可使用。": "Stored in this device's Vault by default; works with zero setup.",
  "R2 多设备同步": "R2 multi-device sync",
  "把同一个清单放进一个私有 R2 桶的 .linkr2/ 前缀，其他设备即可同步；公开桶会被拒绝。": "Store one manifest under .linkr2/ in a private R2 bucket to sync other devices. Public buckets are rejected.",
  "该桶在 Cloudflare 统计中会多 1 个系统元数据对象；文件浏览器默认隐藏它，但统计不会扣除。": "This bucket adds one system metadata object to Cloudflare stats. LinkR2 hides it from file browsing but does not subtract it from analytics.",
  "这个 Workspace 桶当前开启了公开访问。Collections 清单可能已被公开读取，已暴露的 manifest 无法收回；请立即关闭公开访问或迁移 Workspace。": "This workspace bucket currently has public access enabled. The Collections manifest may already be readable publicly, and an exposed manifest cannot be recalled. Disable public access or move the workspace immediately.",
  "无法确认 Workspace 桶的公开访问状态。请检查 Cloudflare API Token 权限。": "Could not confirm the workspace bucket's public access status. Check the Cloudflare API token permissions.",
  "刷新状态": "Refresh status",
  "停用同步": "Disable sync",
  "选择 Workspace 桶": "Select workspace bucket",
  "需要配置具备 Workers R2 Storage 权限的 Cloudflare API Token 后才能开启同步。": "Configure a Cloudflare API token with Workers R2 Storage permission before enabling sync.",
  "只允许私有桶；如果无法确认公开访问状态，同步不会开启。": "Private buckets only; sync stays off when public access cannot be confirmed.",
  "开启 R2 同步": "Enable R2 sync",
  "显示系统元数据": "Show system metadata",
  "在文件浏览器显示 .linkr2/ 下的系统对象；它们始终只读。": "Show .linkr2/ system objects in the file browser; they are always read-only.",
  "打开位置": "Open location",
  "此账号/桶尚未配置": "Account/bucket not configured",
  "移出项目架": "Remove from collection",
  "这个 Collection 引用的账号或桶尚未配置。": "The account or bucket referenced by this collection is not configured.",
  "已移出项目架，原文件未受影响": "Removed from collection; original file unchanged",
  "已删除项目架，原文件未受影响": "Collection deleted; original files unchanged",
  "这个文件不是有效的 Collections JSON。": "This file is not valid Collections JSON.",
  "已导入并合并 Collections 清单": "Imported and merged Collections manifest",
  "R2 同步": "R2 sync",
  "本机": "Local",
  "项目架": "Collections",
  "导入": "Import",
  "同步设置": "Sync settings",
  "新建项目架": "New collection",
  "Workspace 桶已开启公开访问。Collections 清单可能正在暴露，已暴露的 manifest 无法收回；请立即关闭公开访问或迁移 Workspace。": "This workspace bucket has public access enabled. The Collections manifest may be exposed, and an exposed manifest cannot be recalled. Disable public access or move the workspace immediately.",
  "正在读取项目架…": "Loading collections…",
  "本机最近上传 / 未归类": "Local recent uploads / uncollected",
  "还没有项目架。创建一个，把散落在不同桶的文件放进同一个视图里。": "No collections yet. Create one to group files from different buckets in a single view.",
  "项目架只保存文件引用，不移动、不复制原文件，也不会改变已有分享链接。": "Collections only store file references. They never move, copy, or modify original files or change existing share links.",
  "本机最近 {days} 天的上传/复制记录，排除已加入任意项目架的文件。不会写入清单。": "Local uploads/copies from the last {days} days, excluding files already in any collection. Never written to the manifest.",
  "没有本机最近未归类文件。": "No recent uncollected local files.",
  "加入项目架": "Add to collection",
  "{count} 个引用 · 不移动原文件": "{count} references · originals stay put",
  "编辑项目架": "Edit collection",
  "删除项目架": "Delete collection",
  "这个项目架还没有文件。从文件浏览器选中文件，右键或使用选择栏加入。": "This collection has no files yet. Select files in the browser and add them from the context menu or selection bar.",
  "请选择一个项目架。": "Select a collection.",
  "只会删除这个项目架及其引用，不会删除任何原文件，也不会影响已分享的链接。": "Only this collection and its references are deleted. No original files or existing share links are affected.",
  "这些文件已在项目中": "These files are already in the collection",
  "已加入 {count} 个文件": "Added {count} file(s)",
  "已创建项目并加入 {count} 个文件": "Created collection and added {count} file(s)",
  "项目架只保存文件引用，不会移动、复制或修改原文件。": "Collections store references only; files are never moved, copied, or modified.",
  "已存在": "Already added",
  "还没有项目架，先创建一个。": "No collections yet—create one first.",
  "创建并加入": "Create & add",
  "启用这些规则会删除 .linkr2/ 下的系统元数据（包括 Collections 清单）。如果这个桶用作 Workspace，请把规则前缀改到其他目录或关闭自动删除。": "These rules delete system metadata under .linkr2/ (including the Collections manifest). If this bucket is a workspace, change the rule prefix or disable automatic deletion.",
  "当前连接尚未识别账号标识。": "This connection has no recognized account identity.",
  "系统元数据对象不能加入项目架。": "System metadata objects cannot be added to collections.",
});

Object.assign(EN, {
  "保存": "Save",
  "保存中…": "Saving…",
  "可选": "Optional",
  "名称": "Name",
});

Object.assign(EN, {
  "校验引用": "Validate references",
  "失效引用": "Broken reference",
  "已校验 {total} 个引用，发现 {invalid} 个失效引用": "Checked {total} references; {invalid} are missing",
  "已校验 {total} 个引用，全部有效": "Checked {total} references; all valid",
});

Object.assign(EN, {
  "没有可校验的引用（账号/桶尚未配置）。": "No references can be validated (account/bucket not configured).",
});

Object.assign(EN, {
  "执行计划": "Action plan",
  "正在预检": "Preflighting",
  "预计 Class A": "Estimated Class A",
  "预计 Class B": "Estimated Class B",
  "影响未过期链接": "Active links affected",
  "正在检查配额与已发链接…": "Checking quotas and issued links…",
  "预检暂不可用：{message}": "Preflight is unavailable: {message}",
  "执行计划 · 生成分享链接": "Plan · Generate share links",
  "生成链接本身不产生额外 Class A/B；每次通过链接访问下载按实际请求计入 Class B。": "Creating links does not add Class A/B operations; each download through a link is billed as Class B by actual requests.",
  "执行计划 · 加入项目架": "Plan · Add to collection",
  "本地整理不产生 Class A；开启 R2 Workspace 同步后，清单写入会计入 1 次真实 Class A，但不会被上传配额阻止。": "Local organization costs no Class A. With R2 workspace sync enabled, the manifest write counts as one real Class A but is not blocked by upload quotas.",
  "移动会使这些未过期分享链接失效，且无法撤销。": "Moving will invalidate these unexpired share links and cannot be undone.",
  "生成 {count} 条链接": "Generated {count} link(s)",
  "加入 {count} 个文件": "Added {count} file(s)",
  "执行计划 · 移动": "Plan · Move",
  "执行计划 · 复制": "Plan · Copy",
});

Object.assign(EN, {
  "选择下载保存的文件夹": "Choose a folder to save downloads",
  "一次最多下载 100 个文件。": "You can download up to 100 files at a time.",
  "正在下载，请稍候。": "A download is already in progress. Please wait.",
  "正在下载到文件夹…": "Downloading to folder…",
  "下载失败": "Download failed",
  "没有文件被下载。": "No files were downloaded.",
  "已下载 {count} 个文件，{failed} 个失败": "Downloaded {count} · Failed {failed}",
  "已下载 {count} 个文件到文件夹": "Downloaded {count} files to the folder",
  "下载到文件夹…": "Download to folder…",
  "下载到文件夹": "Download to folder",
  "下载到此处": "Download here",
  "选择已有的本地素材目录，或保存到其他文件夹。":
    "Choose an existing local material folder, or save to another folder.",
  "本地素材目录": "Local material folders",
  "还没有本地素材目录，请先在侧边栏新建或关联文件夹。":
    "No local material folders yet. Create or link one from the sidebar first.",
  "读取文件夹列表…": "Loading folders…",
  "（根目录）": " (root)",
  "其他文件夹": "Other folder",
  "选择中…": "Selecting…",
  "选择其他文件夹…": "Choose another folder…",
});

Object.assign(EN, {
  "删除后不可恢复，相关公开链接也会失效。":
    "Deletion is permanent, and any public links to these files will stop working.",
});

Object.assign(EN, {
  "图片信息": "Image info",
  "文件信息": "File info",
  "收起信息栏": "Hide info",
  "展开信息栏": "Show info",
  "点击复制 {label}": "Click to copy {label}",
  "已复制 {label}": "{label} copied",
  "信息": "Info",
  "无法加载图片": "Could not load image",
  "图片加载失败，可能文件已损坏或格式不受支持。":
    "The image failed to load. The file may be damaged or use an unsupported format.",
  "元数据": "Metadata",
  "尺寸": "Dimensions",
  "格式": "Format",
  "公开链接": "Public URL",
  "缩小": "Zoom out",
  "放大": "Zoom in",
  "缩放比例": "Zoom level",
  "适应": "Fit",
  "适应窗口": "Fit to window",
  "实际大小": "Actual size",
  "键盘": "Keyboard",
  "快捷键": "Shortcuts",
  "复制路径": "Copy path",
  "切换图片": "Switch image",
  "缩放": "Zoom",
  "复制云端链接": "Copy cloud link",
  "获取云端链接…": "Get cloud link…",
  "丢到桶…": "Send to bucket…",
});
