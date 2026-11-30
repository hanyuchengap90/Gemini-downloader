# Gemini下载器 · Gemini Image Helper

> 一个 Chrome 扩展：在 [Gemini](https://gemini.google.com) 对话里**批量下载图片**、**按提示词列表批量生成图片**。

![Manifest V3](https://img.shields.io/badge/Manifest-V3-blue) ![Chrome 116+](https://img.shields.io/badge/Chrome-116%2B-green) ![License MIT](https://img.shields.io/badge/license-MIT-lightgrey)

<!-- 截图：建议放 docs/screenshot.png，注意打码账号名和对话列表 -->
<!-- ![screenshot](docs/screenshot.png) -->

在 Gemini 里一张张点下载、一条条粘贴提示词很费时间。这个扩展把这两件事交给侧边栏：扫一遍对话、勾选、一键全部存下来；或者贴一列提示词，让它挨条发送、等出图、自动保存。

## 功能

### 批量下载
- **自动加载完整历史**：向上滚动直到对话全部加载，长对话里的旧图也不会漏。
- **缩略图勾选**：全选 / 全不选 / 反选，或按序号选（如 `1-10,15,20-`）。
- **两种画质**
  | 方式 | 原理 | 画质 | 速度 |
  |---|---|---|---|
  | 完整尺寸（默认） | 触发 Gemini 自带的「下载完整尺寸的图片」，截获它拉取的原图后由扩展保存 | 与手动下载同一文件 | 每张约 3–5 秒 |
  | 页面分辨率 | 把页面上已显示的图导出为 PNG / JPG / WEBP | 页面显示尺寸 | 很快 |
- 完整尺寸失败时可自动改用页面分辨率。
- **自动整理**：`下载目录/子文件夹/对话标题/001_提示词前30字.jpg`，文件名模板可自定义。

### 批量生成
- **目标对话**：当前对话 / 新开一个对话 / 每条提示词各开一个新对话 / 指定对话链接。
- **提示词列表**：每行一条，或用空行分隔（适合多行提示词）。
- **统一前缀、每条重复 N 次、间隔、单条超时**。
- **生成完自动下载**该条回复里的图片。
- 某条失败可选择跳过继续或立即停止，全程有日志。

## 安装

目前未上架 Chrome 应用商店，需要手动加载：

1. 下载本仓库（`Code → Download ZIP` 并解压，或 `git clone`）。
2. Chrome 打开 `chrome://extensions`，打开右上角「**开发者模式**」。
3. 点「**加载已解压的扩展程序**」，选择本项目文件夹（包含 `manifest.json` 的那一层）。
4. 打开 Gemini，点工具栏里的扩展图标，右侧弹出侧边栏。

> 安装或更新扩展后，**刷新一下已打开的 Gemini 页面**。

## 使用

**批量下载**：打开一个对话 → 侧边栏「批量下载」→「扫描当前对话」→ 勾选 → 选画质 →「下载选中」。

**批量生成**：侧边栏「批量生成」→ 选目标对话 → 粘贴提示词 → 「开始批量生成」。建议先用 2 条试跑。

**设置**
| 项 | 说明 |
|---|---|
| 保存位置 | Chrome 下载目录下的子文件夹，可多级，如 `Gemini/客户A` |
| 按对话标题建文件夹 | 默认开启 |
| 文件名模板 | `{n}` 序号 · `{turn}` 第几轮 · `{prompt}` 提示词前 30 字 · `{title}` 对话标题 · `{date}` · `{time}` |
| 页面分辨率格式 | PNG / JPG / WEBP |
| 失败回退 | 完整尺寸失败时改用页面分辨率 |

### 小贴士
- **想存到其他磁盘**：Chrome 扩展只能写入下载目录。可以把 Chrome「设置 → 下载内容 → 位置」改到目标目录，或在下载目录里建一个软链接（macOS `ln -s`，Windows `mklink /J`）。
- 关闭 Chrome 的「**下载前询问每个文件的保存位置**」，否则每张图都会弹窗。
- 提示词前缀可以写「请直接生成一张图片，不要只输出提示词：」，减少 Gemini 只回文字的情况。
- Gemini 有出图额度和频率限制，量大时把间隔调大（默认 8 秒）。
- 批量生成期间保持侧边栏打开、Gemini 标签页不要关。

## 工作原理

```
sidepanel.html/js   侧边栏 UI、任务编排（扫描、下载队列、生成队列）
content.js          运行在 Gemini 页面：扫描对话与图片、导出画布、填写并发送提示词、判断生成完成
page-hook.js        运行在页面主世界：仅在下载时短暂"布防"，截获 Gemini 拉取的完整尺寸原图
background.js       调用 chrome.downloads 保存文件；取消 Gemini 自己触发的重复下载
```

- **完整尺寸**：Gemini 展示用的是缩略尺寸（如 `=s1376-rw`），原图地址是带签名的临时链接，无法直接拼出来。扩展点 Gemini 自带的下载按钮，`page-hook.js` 包装 `window.fetch`，只在下载那一刻截获返回的原图 Blob，交给扩展保存。
- **生成完成判断**：最后一轮的提问与刚发送的内容一致 → 停止按钮消失 → 图片加载完成 → DOM 稳定数秒。
- **不联网、不收集数据**：除了 Gemini 页面本身的请求，扩展不访问任何其他服务器，设置只存在本地 `chrome.storage`。

### 权限说明
| 权限 | 用途 |
|---|---|
| `downloads` | 保存图片 |
| `storage` | 保存设置 |
| `sidePanel` | 侧边栏界面 |
| `tabs` / `scripting` | 识别当前 Gemini 标签页、跳转对话、页面未注入脚本时补注入 |
| `https://gemini.google.com/*` | 只在 Gemini 页面运行 |

## 已知限制

- 依赖 Gemini 页面结构，**Gemini 改版后可能失效**。选择器集中在 `content.js` 顶部的 `SEL`，通常改这里即可。
- 只识别 Gemini **生成**的图片，不包括你上传的图片。
- 界面文字按中文 / 英文版 Gemini 适配（「发送 / Send」「停止 / Stop」）。
- 保存位置受 Chrome 下载目录限制（见上方小贴士）。
- 批量生成依赖界面自动化，Gemini 出现验证、额度用尽或报错时会按超时/失败处理。

## 开发

无构建步骤，纯原生 JS。修改后在 `chrome://extensions` 点扩展卡片上的刷新按钮，再刷新 Gemini 页面。

```
gemini-image-helper/
├── manifest.json
├── background.js
├── content.js
├── page-hook.js
├── sidepanel.html
├── sidepanel.js
└── icons/
```

欢迎提 Issue / PR，尤其是 Gemini 改版后的选择器修复。提 Issue 时请附上侧边栏日志截图和 Chrome 版本。

## 免责声明

本项目是个人开源工具，与 Google 无关，不是 Google 官方产品。请遵守 [Gemini 使用条款](https://policies.google.com/terms)和所在地法律，合理控制自动化频率；生成内容的版权与使用责任归使用者本人。

## License

[MIT](LICENSE)
