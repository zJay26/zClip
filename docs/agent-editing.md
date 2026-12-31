# 让外部 AI 使用 zClip 剪辑

以下步骤适用于 zClip 3.1。zClip 在本机读取素材、预览和编码。客户端可看到工具返回的文件名、媒体内容、画面和字幕，使用云端模型时请按素材保密要求决定授权范围。

## 首次连接

1. 启动 zClip，按 `Ctrl+,`，打开「AI 与 MCP」，启用「本地 MCP 服务」。端口填 0 可自动分配。
2. 仅添加这个任务需要的素材和交付文件夹。客户端可通过 `get_workspace` 查看授权目录、只读开关与批量上限，通过 `list_media` 分页查看指定目录里的素材。当前工程已打开的片段可以直接通过 ID 读取。
3. 选择 Codex、Cursor、Claude Code 或 Claude Desktop，复制对应配置，合并进客户端的 MCP 设置。stdio 桥接器使用本机 Node.js 和 zClip 生成的连接文件。连接时保持 zClip 运行。如果选择 HTTP 配置，请妥善保管其中的令牌。轮换令牌或更改地址后需更新 HTTP 配置。
4. 首次可打开已有工程并保持只读，要求 AI 执行 `inspect_timeline`、试剪和合成预览。要导入、提交、保存或导出时关闭只读。外部剪辑无需开启应用内助手，无需安装语音模型。

## 可直接交给 AI 的任务

> 用 zClip MCP 剪当前项目。先读取时间线，抽帧查看片头、场景切换和结尾，检测静音。保留自然停顿，每个剪点留少量余量。先试剪并检查合成画面，确认口型、字幕和画面没被误删再提交。存一份新的可编辑工程，把成片和前 15 秒预告分别导出为 MP4，每个文件不超过 25 MB。检查时长、音视频轨、实际大小和关键帧。列出成片路径、修改摘要和仍需人工确认的地方。遇到工程变化先重新读取，不覆盖原文件。

将其中时长、文件上限、画幅和保留片段改成自己的需求。对需要通看或听辨的内容，少量抽帧或静音阈值不足以作出判断。

## 裁切画面

对视频或图片调用 `set_clip_operation`，指定 `operation` 为 `crop`、`enabled` 为 `true`。例如从 1920 × 1080 素材正中取正方形，可传入 `params` 为 `{"x":420,"y":0,"width":1080,"height":1080}`。坐标以原素材显示方向的左上角为原点，使用整数像素。裁切发生在区域遮挡之后、构图变换之前。此操作保留项目画布，需要改变成片比例时另行设置画布。将 `enabled` 设为 `false` 可停用裁切。

## 工具使用顺序

| 目标 | 调用与注意事项 |
| --- | --- |
| 了解项目 | `inspect_timeline` 默认每类 40 条，最多 100 条。用 `startTime`、`endTime`、`offset` 缩小范围，按 `nextOffset` 翻页。字幕正文默认省略，按需传 `includeText: true`。记录 `documentId`、`documentRevision` 和目标片段 ID。 |
| 导入并分析 | `get_workspace` → `list_media` → `probe_media` → `import_media`，随后重新读取时间线。用 `extract_frames` 看源画面，`detect_scenes`、`detect_silence`、`analyze_loudness` 分别提供切镜、静音和响度信息。源素材与时间线坐标要区分，尤其是已经裁剪或变速的素材。 |
| 规划改动 | 将剪辑命令交给 `batch_edit`，先带 `dryRun: true` 查看时长和片段数变化。一次最多 200 步。导入、保存、撤销与重做单独调用。预演生成的 ID 仅在试剪副本有效。 |
| 看最终构图 | `preview_timeline` 传入同一组 `commands` 和修改后时间线上的 1–6 个 `timestamps`，返回合成 JPEG。省略 `commands` 可检查当前工程。预览按烧录字幕、480p 渲染，检查软字幕时还需验证实际字幕流。 |
| 提交 | 复用相同命令和检查时取得的两个版本字段，省略 `dryRun` 或设为 false。失败回滚，成功后整组可一次撤销。重新读取 ID 和版本再执行依赖新片段的操作。若版本过期，请重新检查本地编辑并重新规划。 |
| 交付 | `save_project_copy` 保存到授权目录下新的 `.zclip`，保留当前工程路径。媒体仍引用原文件。单项可用 `export_timeline`，多段、多规格或耗时任务用 `export_batch`。 |
| 检查 | 用 `get_export_job` 轮询任务 ID，逐一检查 `result.files`、`error`。对已完成文件调用 `verify_export` 查看 `ok`、`issues`、流、字节及秒数。再用 `extract_frames` 检查成片。取消用 `cancel_export_job`，已完成的文件保留。 |

## 示例参数

时间以秒为单位，区间含起点、不含终点。以下示例假设片段从 0 秒开始且至少持续 12 秒。将示例 ID、修订号和路径替换为实际读出的值。先调用 `batch_edit`。

```json
{
  "expectedDocumentId": "document-id",
  "expectedRevision": 7,
  "dryRun": true,
  "commands": [
    {
      "type": "set_clip_operation",
      "clipId": "clip-id",
      "operation": "privacy",
      "enabled": true,
      "params": { "mode": "blur", "x": 65, "y": 10, "width": 30, "height": 18, "strength": 65 }
    },
    {
      "type": "cut_ranges",
      "clipId": "clip-id",
      "ranges": [
        { "startTime": 2.1, "endTime": 2.8 },
        { "startTime": 7.2, "endTime": 8.5 }
      ],
      "closeGap": true
    },
    {
      "type": "add_subtitle",
      "text": "周末现场",
      "startTime": 0,
      "endTime": 1.8,
      "title": {
        "x": 50, "y": 22, "fontSize": 48, "fontColor": "#FFFFFF",
        "backgroundColor": "#000000", "backgroundOpacity": 55, "bold": true
      }
    }
  ]
}
```

- 传给 `preview_timeline` 时保留两个版本字段和 `commands`，把 `dryRun` 换为 `"timestamps": [0.5, 2.05, 2.15, 6.6]`。确认结果后按原参数提交，设 `dryRun` 为 false。若需要先征求用户确认，在提交前暂停。
- `cut_ranges` 一次处理同一片段内互不重叠的区间，所有区间按该命令执行前的时间线定位。联动媒体随剪，默认收起可消除的空隙。其他轨道仍有素材时，实际时长变化以试剪结果为准。
- 遮挡矩形以源画面左上角为原点，位置、宽高以百分比给出。每个片段支持一个固定区域，模式可选 `mosaic` 或 `blur`。只需遮挡部分时段时先分割，再读取新 ID 执行遮挡。运动目标需分段检查，导出前逐段确认隐私区域。
- 图片默认 5 秒。用 `move_clip` 调整开始时间与轨道，`set_clip_operation` 的 `transform` 调整构图，`speed` 改变显示时长。标题用独立的 `title` 属性，普通字幕省略该属性。标题保留在视频画面中，不进入 SRT 或软字幕轨。

提交后重新查询工程，再调用 `export_batch`。输出文件名必须尚未存在。每项可独立设置格式、画质、区间和目标大小。

```json
{
  "expectedDocumentId": "document-id",
  "expectedRevision": 8,
  "jobs": [
    { "outputPath": "D:/Delivery/full.mp4", "format": "mp4", "quality": "high", "resolution": "original", "targetSizeMB": 25 },
    { "outputPath": "D:/Delivery/teaser.mp4", "format": "mp4", "quality": "medium", "resolution": "720p", "range": { "startTime": 0, "endTime": 5 }, "targetSizeMB": 4 }
  ]
}
```

同一批次按同一工程快照顺序处理 1–100 项。先验证队列路径和区间，再逐项渲染。任务状态包括 `running`、`completed`、`failed`、`canceled`。关闭服务会停止当前批次并清除内存中的任务记录。请在会话内取得结果。举例检查预告。

```json
{ "filePath": "D:/Delivery/teaser.mp4", "expectedDuration": 5, "maxBytes": 4000000, "requireAudio": true, "requireVideo": true }
```

`targetSizeMB` 支持 MP4、MOV、MKV、WebM，1 MB 按 1,000,000 字节计算。编码前预留容器和音频空间，超限时至多降码率重试一次。预算过小或重试后仍超限会明确失败。可缩短时长或增大上限。时长验证容差为 0.1 秒。字幕流检查适用于软字幕，烧录字幕应抽帧检查。

## 开发验收

Windows 上先构建并解包，然后运行 `npm run check:agent`。也可用 `node scripts/check-agent-workflow.mjs <win-unpacked 路径>` 指定测试包。脚本创建临时配置和带音轨的测试视频，通过包内 stdio 桥完成试剪、预览、提交、版本冲突、另存、批量导出、验证、撤销重做与取消，结束后清除该次临时目录。
