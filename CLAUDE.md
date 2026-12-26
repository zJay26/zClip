# CLAUDE.md

本文件为 Claude Code（claude.ai/code）在本仓库中工作时提供指导。

## 构建与开发命令

```bash
npm run dev              # 启动 Electron + Vite 开发模式（热重载）
npm run build            # 生产构建（electron-vite）
npm run start            # 预览构建后的应用
npm run typecheck        # TypeScript 类型检查（node + web）
npm run typecheck:web    # 仅渲染进程类型检查
npm run typecheck:node   # 仅主进程类型检查
npm run test:ui          # 运行 Vitest 测试
npm run test:ui:update   # 运行测试并更新快照
npm run dist             # 打包 NSIS 安装程序
npm run readme:generate  # 生成动图演示 README
```

## 架构（Electron + React + FFmpeg）

### 分层结构

```
src/main/          # Electron 主进程（Node.js）
src/preload/       # contextBridge 安全隔离层
src/renderer/      # React UI（Chromium）
src/shared/        # 共享类型与纯工具函数（两端共用）
```

### 数据流

- **项目 Zustand Store**（`src/renderer/src/stores/project-store.ts`）管理片段、字幕、时间轴、操作、撤销/重做历史和导出状态。
- **Preload 桥接**（`src/preload/index.ts`）通过 `window.api` 暴露 IPC——渲染进程从不直接访问 Node.js。
- **IPC 处理**（`src/main/ipc/`）在主进程中注册：媒体探测、项目文件读写、导出任务。
- **操作**是 `MediaOperation[]` 数组（trim、speed、volume、pitch、transform、fade），按片段 ID 挂载在 `operationsByClip` 中。
- **时间轴导出**按范围裁剪片段，通过 `export-service.ts` 中的 `buildTimelineFFmpegArgs` 构建 FFmpeg 滤镜图，spawn 进程并上报进度。

### 主进程（`src/main/`）

- `index.ts` — 窗口创建、`local-media://` 协议注册、单实例锁、CLI 文件解析
- `services/ffmpeg.ts` — 薄封装层：`probe()` 读取元数据，`runFFmpeg()` 执行并解析进度
- `services/media-engine.ts` — 将单片段 `MediaOperation[]` 翻译为 FFmpeg 参数（滤镜图）
- `services/export-service.ts` — 多片段时间轴导出：范围裁剪、filter_complex 构建、分辨率/质量映射、ETA 计算
- `services/audio-filters.ts` — 构建音频滤镜链（atempo、rubberband、volume），大范围变速时自动倍频
- `services/project-files.ts` — `.zclip` 项目 JSON 读写、自动保存、最近打开记录
- `services/media-preview.ts` / `media-proxy.ts` — 缩略图/波形生成、代理文件管理

### 渲染进程（`src/renderer/src/`）

- **布局**：`AppLayout.tsx` — 主框架（键盘快捷键、拖拽导入、自动保存、标题栏 + 预览 + 时间轴，卡片式布局）；`TopToolbar.tsx` 即自绘标题栏（`-webkit-app-region: drag`，系统窗口按钮由 `titleBarOverlay` 提供）；`WelcomeScreen.tsx` 空项目欢迎页；`SettingsDialog.tsx` 设置（主题/语言/缓存/更新/快捷键/关于）
- **组件**：`Timeline/*`、`Controls/*`（Trim、Speed、Volume、Pitch、Transform、Fade、Canvas）、`Preview/VideoPreview`、`Export/ExportDialog`
- **Hooks**：`useVideoPlayer.ts` — requestAnimationFrame 驱动的时间轴播放头及音频同步；`useAudioPlaybackEngine.ts` — Web Audio API 混音，并按需使用 FFmpeg 音调代理；`useExport.ts` — 导出生命周期（对话框、IPC 事件、进度）
- **Store 辅助**：`project-store-helpers.ts` — 快照/恢复、裁剪边界、轨道管理；`timeline-overlap.ts` — 片段重叠碰撞解决；`merge-selection.ts` — 片段合并校验逻辑
- **UI 基础组件**位于 `components/ui/`：Button、IconButton、Badge、Dialog、ConfirmDialog、Panel、ProgressBar、SegmentedControl、ToggleGroup（互斥选项）、Menu、ContextMenu、Toast、Tooltip、InspectorSection
- **界面偏好**：`stores/ui-store.ts`（吸附、循环、预览音量、参考线，存 localStorage，不进项目文件）；`contexts/preferences.tsx`（主题 dark/light/system 与语言）
- **设计令牌**：`styles/globals.css` 的 CSS 变量 + `tailwind.config.js` 映射；滑块填充通过 `--fill` 变量画在轨道上

### 共享层（`src/shared/`）

- `types.ts` — 所有接口定义：TimelineClip、MediaInfo、MediaOperation（可辨识联合类型）、ExportOptions、ProjectData、IPC 频道常量
- `timeline-utils.ts` — 纯时间模型函数：裁剪/变速计算、可见时长、叠加顺序、时间点查片段
- `media-info-utils.ts` — FFprobe JSON → MediaInfo 解析器（正确处理音频文件中的封面图，不将其视为视频流）

### AI 剪辑、MCP 与字幕

- `main/ipc/agent.ts` 和 `preload/agent.ts` 桥接配置、分析与编辑请求。`main/services/mcp-config.ts` 负责授权目录和加密密钥，`mcp-server.ts` 提供本地 MCP 服务，`scripts/zclip-mcp-stdio.mjs` 连接 stdio 客户端。
- `main/services/ai-assistant.ts` 解析上下文锚点，用 Node fetch 运行可取消的工具循环。它与外部 MCP 共用 `mcp-tools.ts` 和 `mcp-registry.ts` 的参数校验、只读模式及活动事件。助手可在 MCP 服务关闭时使用。
- `renderer/src/components/Agent/AgentCommandBar.tsx` 提供 Ctrl+K。`lib/agent-recipes.ts` 先完成本地分析，再通过 `stores/agent-commands.ts` 将编辑提交为单个历史事务。`stores/agent-ui-store.ts` 和 `hooks/useAgentBridge.ts` 连接活动抽屉、时间线高亮和撤销操作。
- `main/services/media-analysis.ts` 用 FFmpeg 检测静音、场景、响度及抽帧，`transcription-service.ts` 调用本地 ASR。`shared/transcript-timing.ts` 按裁剪和速度映射字幕，`shared/subtitle-utils.ts` 处理 SRT/WebVTT 与字幕样式。`shared/agent-types.ts` 定义编辑命令、项目摘要与助手协议。

## 关键模式

- **媒体操作**独立启用/禁用；导出和预览均检查 `op.enabled`
- **撤销/重做**使用基于快照的历史记录（`ProjectSnapshot`），存储在 `historyPast[]` / `historyFuture[]` 中
- **链接组**在移动、裁剪、删除、变速等操作中保持视频+音频配对同步
- **时间轴重叠解决**（`resolveClipOverlaps`）自动将重叠片段向右推；活动片段（正在拖拽/裁剪的）拥有优先权
- **音频播放**使用受数量上限约束的 `<audio>` 控制器与 Web Audio API 完成多轨混音、音量和淡化；变调片段按需生成并复用 FFmpeg 音调代理
- **导出进度**从 FFmpeg 的 `-progress pipe:1` 标准输出解析（`out_time_us`、`speed`、`progress` 字段），ETA 通过最近样本中位数平滑
- **路径别名**：`@shared` → `src/shared`，`@renderer` → `src/renderer/src`
