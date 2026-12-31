<p align="center">
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

<p align="center">
  <a href="https://github.com/zJay26/zClip/releases/latest">
    <img src="./docs/icon/zClip.png" alt="zClip 图标" width="144" />
  </a>
</p>

<h1 align="center">zClip</h1>

<p align="center"><em>A local-first, offline Windows video editor without subscriptions.</em></p>
<p align="center"><strong>只想简单剪一段视频，不必启动一整套专业软件，也不该在导出时才被要求开通会员。</strong></p>
<p align="center">zClip 是一款面向 Windows 的免费开源本地视频剪辑器：素材不上传，常用剪辑和导出在自己的电脑上完成。</p>

<p align="center">
  <a href="https://github.com/zJay26/zClip/releases/latest"><img src="https://img.shields.io/github/v/release/zJay26/zClip?style=flat-square&label=%E7%89%88%E6%9C%AC" alt="最新版本" /></a>
  <a href="https://github.com/zJay26/zClip/releases"><img src="https://img.shields.io/github/downloads/zJay26/zClip/total?style=flat-square&label=%E4%B8%8B%E8%BD%BD" alt="下载次数" /></a>
  <a href="https://github.com/zJay26/zClip/actions/workflows/ci.yml"><img src="https://github.com/zJay26/zClip/actions/workflows/ci.yml/badge.svg" alt="CI 状态" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/zJay26/zClip?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="https://github.com/zJay26/zClip/releases/download/v3.1.0/zClip.Setup.3.1.0.exe"><strong>下载 Windows 安装包</strong></a>
  ·
  <a href="#demo">Demo</a>
  ·
  <a href="#三步开始剪辑">三步上手</a>
</p>

> [!WARNING]
> `v3.1.0` 的 Windows 安装包尚未进行商业代码签名，Windows 可能显示“未知发布者”或 SmartScreen 提示。请只从本仓库 Releases 下载，并用同一页面的 `SHA256SUMS.txt` 核对文件；详情见[首次运行说明](#windows-首次运行提示)。

## zClip 解决什么麻烦

- **小需求不想上重工具：** 剪掉开头结尾、拼几个片段、加一段音乐，不值得先等大型专业软件启动和建工程。
- **不想被导出卡住：** zClip 没有登录、VIP 清晰度或导出次数限制，安装后就能使用完整功能。
- **不想上传素材：** 媒体解析、预览和导出都在本机完成，私人录像和工作素材不必交给在线服务。
- **不想先学一门课：** 导入素材、拖到时间线、剪好后导出，常用流程尽量保持短而直接。

## 适合谁

- 偶尔要处理课程、会议、录屏、游戏片段或社交媒体素材的 Windows 用户
- 希望快速裁剪、拼接、调音量或转成常见格式的内容创作者
- 在意隐私，希望素材留在本机的人
- 想研究或二次开发一个完整 Electron + FFmpeg 桌面项目的开发者

## Demo

<p align="center">
  <img src="./docs/demo/demo.webp" alt="zClip 操作演示" />
</p>

## 下载

当前版本：`3.1.0`，支持 Windows 10/11 x64。

<p align="center">
  <a href="https://github.com/zJay26/zClip/releases/download/v3.1.0/zClip.Setup.3.1.0.exe">
    <img src="https://img.shields.io/badge/%E4%B8%8B%E8%BD%BD_Windows_%E5%AE%89%E8%A3%85%E5%8C%85-6D5DFB?style=for-the-badge&logo=windows&logoColor=white" alt="下载 Windows 安装包" />
  </a>
</p>

- [查看本版本说明](https://github.com/zJay26/zClip/releases/tag/v3.1.0)
- [下载 SHA-256 校验和](https://github.com/zJay26/zClip/releases/download/v3.1.0/SHA256SUMS.txt)
- [查看签名状态](https://github.com/zJay26/zClip/releases/download/v3.1.0/SIGNING_STATUS.txt)

## 三步开始剪辑

1. 打开 zClip，把视频或音频拖进窗口，也可以点击“导入媒体”。
2. 在时间线上分割、移动、裁剪片段，按需要调整画面、速度、音量、音调或转场。
3. 点击右上角“导出”，选择格式和清晰度，等待本机处理完成。

项目可保存为 `.zclip` 文件；下次双击即可继续。自动保存、最近项目恢复和素材丢失后的重新定位也已内置。

## 能做什么

- 同时导入多个视频和音频，使用多轨时间线组合内容
- 分割、复制、剪切、粘贴、删除、撤销与重做
- 调整画布尺寸、背景、FPS，以及片段位置、缩放和旋转
- 调整片段入点和出点、速度、音量、音调和淡入淡出
- 使用七种转场，并直接在预览画面中拖动定位
- 导出整条时间线、选中片段或自定义范围，显示进度、速度与预计剩余时间

### v3.1.0 有什么新变化

- 选中视频或图片，在「片段 → 画面 → 画面裁切」拖动四边或四角，或输入原素材像素坐标和宽高。支持自由、原比例、16:9、9:16、4:3、3:4 和 1:1。
- 默认保持项目画布。需要去掉黑边或改变成片比例时，选择「匹配裁切」同步调整所有轨道共用的画布。两项修改可一起撤销。原文件保持不变。
- 裁切范围按片段保存。已有马赛克与模糊仍对准原素材。含裁切操作的工程需用 3.1 或更高版本打开，请为旧版另存副本。

### 如何更新

在设置中打开“软件更新”。首次运行或距上次检查已超过 6 小时时，会在启动约 10 秒后检查；其余时间按 6 小时间隔检查，关闭应用时不会唤醒或联网。可以取消勾选“每 6 小时自动检查更新”，手动检查仍然可用。

点击“选择…”配置下载目录，再点击“下载更新”。安装包保存在所选目录的独立子文件夹中，关闭设置窗口不会停止下载；可使用“取消下载”停止。下载完成后，点击“退出并安装”才会打开普通 Windows 安装向导，未保存项目会先询问是否保存。也可以稍后更新并继续使用当前版本。已下载文件会保留，重启应用后也可从下载目录手动运行安装包。

自动检查仅访问本仓库的 GitHub Release 信息和安装包，不上传媒体或项目；剪辑与导出继续支持离线使用。v2.7.0 及更早版本需要先从 Release 手动安装一次，之后即可使用此功能。

## 剪辑与批量导出

- 视频和音频默认分别在同轨接续。可导入 PNG、JPEG、BMP、WebP 静态图片，默认显示 5 秒。拖动独立标题调整位置，给片段添加矩形马赛克或模糊。遮挡区域固定，分时处理可先分割片段。
- 在设置中选择自动、540p、720p 或仅兼容性代理。预览可以降分辨率，导出始终读取原片。
- 导出可按片段填充时间范围，也可手动指定 1–100 段。每段保留范围内所有轨道，写入新目录。MP4、MOV、MKV、WebM 可设单文件大小上限。超限时至多降低码率重试一次，仍超限会报告失败。

## AI 剪辑与 MCP

让 Codex 等外部 AI 直接剪辑时，打开「设置 → AI 与 MCP」，启用本地服务、授权文件夹并复制客户端配置。无需启用应用内助手。AI 可先读取时间线和分析素材，在独立副本试剪并预览合成帧，再提交一次可撤销的修改、另存工程和批量导出。详见[连接步骤、示例指令与验收方法](docs/agent-editing.md)。

按 `Ctrl+K` 打开命令栏。六个快捷配方都在本机工作，无需 API 密钥。选中片段可剪静音并收紧空隙、按画面切换分割、标准化响度至 −14 LUFS，或用本地语音引擎追加字幕。另两个配方可消除时间线空隙、导出 SRT 文件。每次修改时间线的配方都可一步撤销。转录需先在「设置 → AI 与 MCP」配置本地 Whisper 程序和模型，或本机转录服务。

自然语言助手默认关闭。在同一设置页启用助手，填写支持工具调用的 OpenAI 兼容 API 地址及模型，再测试连接。本机 Ollama 或 LM Studio 可留空密钥。在命令栏用 `@playhead`、`@selected` 或 `@clip:"片段名称"` 指定目标，按 `Ctrl+Enter` 发送。提示词、引用的上下文和工具结果（可能包含转录文字或提取的画面）会发送到你配置的服务。

外部代理可单独启用本地 MCP 服务，并从设置复制客户端配置。助手与 MCP 共用只读模式、授权文件夹和活动记录。在「AI 活动」中可查看编辑、跳转到时间线位置或撤销。

## 它不打算替代什么

zClip 适合日常快速剪辑，但暂时不以专业调色、复杂合成、多机位协作、插件生态或跨平台制作为目标。如果你的工作依赖这些能力，Premiere Pro、DaVinci Resolve 等专业 NLE 会更合适。

## 支持的导出格式

- 视频与动图：`mp4`、`mov`、`mkv`、`webm`、`gif`、`webp`
- 音频：`mp3`、`wav`、`flac`、`aac`、`opus`
- 分辨率：原始、1080p、720p、480p
- 质量：超高、高、中、低、超低与自定义

## Windows 首次运行提示

当前安装包没有 Authenticode 商业签名，因此浏览器或 Windows SmartScreen 可能提示风险：

1. 确认文件来自 `github.com/zJay26/zClip` 的 Releases 页面。
2. 用 `SHA256SUMS.txt` 核对安装包 SHA-256。
3. 若 SmartScreen 拦截，点击“更多信息”，确认应用名为 zClip 后选择“仍要运行”。

未签名并不等于检测到恶意代码，但会降低 Windows 对发布者身份的信任。仓库会公开安装包校验和、签名状态、第三方声明和 SBOM，方便自行核验。

## 常见问题

<details>
<summary>需要联网或登录吗？</summary>

不需要。剪辑与导出均在本机完成，也没有账户系统。下载应用和获取更新时需要访问 GitHub。

</details>

<details>
<summary>为什么第一次运行会看到 Windows 警告？</summary>

因为当前安装包尚未购买商业代码签名证书。请从官方 Release 下载并核对 SHA-256；签名状态会随每个版本一起发布。

</details>

<details>
<summary>旧的 .zclip 项目还能打开吗？</summary>

zClip 3.1 可以打开 v1 和 v2 工程，缺少帧率设置时使用 30 FPS。重新保存采用 schema v2。若需用旧版继续编辑，请先另存副本。

</details>

<details>
<summary>可以在 macOS 或 Linux 上运行吗？</summary>

当前正式支持范围只有 Windows 10/11 x64，其他平台尚未提供经过验证的安装包。

</details>

## 快捷键

<details>
<summary>展开快捷键表</summary>

| 操作 | 快捷键 |
| --- | --- |
| 导入媒体 / 导出 | `Ctrl/Cmd + I` / `Ctrl/Cmd + E` |
| 快捷键帮助 | `F1` |
| 命令栏 / 发送给 AI 助手 | `Ctrl+K` / `Ctrl+Enter` |
| 全选 / 取消选择 | `Ctrl/Cmd + A` / `Esc` |
| 上一个 / 下一个剪辑点 | `↑` / `↓` |
| 时间线起点 / 终点 | `Home` / `End` |
| 删除并关闭空隙 | `Shift + Delete` |
| 新建项目 | `Ctrl/Cmd + N` |
| 打开项目 | `Ctrl/Cmd + O` |
| 保存 / 另存为 | `Ctrl/Cmd + S` / `Ctrl/Cmd + Shift + S` |
| 播放 / 暂停 | `Space` 或 `K` |
| 后退 / 前进 5 秒 | `J` / `L` |
| 前后单帧 | `←` / `→` |
| 前后 1 秒 | `Shift + ←` / `Shift + →` |
| 在播放头处分割 | `C` |
| 复制 / 剪切 / 粘贴 | `Ctrl/Cmd + C` / `X` / `V` |
| 删除 | `Backspace` 或 `Delete` |
| 撤销 / 重做 | `Ctrl/Cmd + Z` / `Ctrl/Cmd + Y` |

</details>

## 给开发者

### 环境要求

- Node.js 22.13+（22.x）或 24+
- npm 10+
- Windows 10/11 x64

```bash
npm install
npm run dev
```

常用验证命令：

```bash
npm run check
npm run pack:dir
npm run check:packaged
```

技术栈为 Electron、React、TypeScript、Zustand、Tailwind CSS 与固定哈希的 FFmpeg/FFprobe 8.1.2。更深入的信任边界与媒体流水线见[架构说明](./docs/architecture.md)。

## 参与项目

- 有 Bug：使用 [Bug report](https://github.com/zJay26/zClip/issues/new/choose)
- 有想法：前往 [Discussions](https://github.com/zJay26/zClip/discussions) 或提交 Feature request
- 想贡献代码：先阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)
- 发现安全问题：不要公开发 Issue，请阅读 [SECURITY.md](./SECURITY.md)
- 想了解方向：查看 [ROADMAP.md](./ROADMAP.md)

如果 zClip 确实帮你省下了时间，欢迎点一个 Star。它会让更多有同样小剪辑需求的人更容易发现这个项目。

## License

[MIT](./LICENSE) © zJay26
