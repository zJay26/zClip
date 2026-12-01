# 导出硬件加速与性能复测

在中文界面，Electron 原生的「文件」「编辑」「视图」「窗口」菜单随应用语言切换。重新打开应用时沿用保存的偏好。

在导出窗口选择 MP4、MOV 或 MKV 后，可以设置「视频硬件加速」。启动时的编码器、当前解码方式和画面滤镜会显示在进度条上方。短任务可以在完成提示中查看最终编码器和回退原因。音频混音和音频编码使用 CPU。

| 时间线与设置 | 视频解码 | 画面合成 | H.264 编码 |
| --- | --- | --- | --- |
| 自动，单段兼容 H.264，原画面大小和默认变换 | 尝试硬解，帧留在显存 | 保留裁剪、时间戳和帧率处理，无像素合成 | 优先硬件 |
| 自动，有字幕、画面叠层、转场、缩放等 | 软件 | CPU 使用原有 FFmpeg 滤镜 | 优先硬件 |
| 含滤镜时也尝试硬件解码 | 输入兼容时尝试硬解 | 每个视频输入窗口传回内存一次，再分支、烧录字幕或合成 | 优先硬件 |
| 仅使用 CPU | 软件 | 原有软件滤镜 | libx264 |

现有的一帧试编码依次探测 NVIDIA NVENC、Intel QSV、AMD AMF。兼容输入为可确认的 8 位 H.264（yuv420p 或 NV12）且无旋转。时间线直通还要求单个连续画面、方形像素、固定源帧率、正常播放速度和匹配的偶数尺寸。单独音轨、音量、音频淡化和范围裁剪仍可使用。旧项目缺少必要的媒体属性，或多个画面输入混有其他编码时，会使用软件解码，仍可使用硬件编码。Windows 上 AMD 对应 D3D11VA，Intel 对应 QSV，NVIDIA 对应 CUDA 硬件帧。

硬解路径遇到驱动、格式或资源限制时，应用按同一工程先尝试 CPU 解码加原硬件编码器，再尝试 libx264。只有通过文件流验证的成片才替换目标文件。WebM、动画和纯音频导出使用原来的编码器。GPU 占用率取决于负载，界面列出当次 FFmpeg 的执行路径。

## 在 Windows 上复测

在已应用补丁的仓库根目录运行。使用 Node.js 22.13+（22.x）或 24+和 npm 10 或更高版本。正常的 Windows x64 安装流程会准备仓库锁定的 FFmpeg 和 FFprobe。

```powershell
npm ci
npm test
npm run check:native-menu
npm run benchmark:export -- --encoder=nvenc --size=1920x1080 --seconds=20 --warmups=1 --runs=3 --out=bench-results
```

`--encoder=auto` 使用应用的探测顺序，`qsv` 和 `amf` 可用来分别复测 Intel 和 AMD。双显卡机器可以各跑一次。省略 `--out` 会在系统临时目录创建新的结果目录。测试期间维持相同的电源模式、驱动和后台负载。

脚本生成固定 30 fps 的 H.264＋AAC 素材，调用产品的时间线编译器，比较两种工程。简单工程含一段原尺寸画面和音频。复杂工程含两个带交叉淡化的剪辑、半透明画中画、烧录字幕和音频。所有模式使用相同分辨率、时长、6,000 kbps 目标视频码率和 128 kbps 目标音频码率。各编码器的画质和实际码率可能有差异。

| 工程 | CPU 基线 | 只换硬件编码器 | 再启用硬解 |
| --- | --- | --- | --- |
| simple | simple/cpu | simple/encode-only | simple/direct，保留显存帧 |
| layered | layered/cpu | layered/encode-only | layered/decode-with-filters，传回内存再合成 |

每种可用模式先预热，再轮换测量顺序。脚本用 FFprobe 检查 H.264、AAC、帧率、帧数、分辨率和时长。硬件用例直接执行对应命令，失败记录为 `failed` 并返回非零退出码。探测不到可用硬件或输入不适合该路径时记为 `skipped`。

## 读报告

`report.json` 包含环境、驱动信息（可获取时）、执行参数、每轮原始测量及中位数。时间范围从 FFmpeg 启动到退出，排除生成测试素材、预热、结果验证与 Electron 界面开销。

- `wallSeconds` 是导出耗时，`cpuSeconds` 是 FFmpeg 报告的用户态和内核态 CPU 时间之和。比较总 CPU 工作量时看后者。
- `cpuPercentOneCore` 以一个逻辑核为 100%，`cpuPercentMachine` 再除以可用逻辑核数。用同一工程的这两项和耗时判断是否同时降低占用和等待时间。
- Windows 采样当前 FFmpeg PID 的 WDDM GPU 引擎计数器。Linux 上可用 `nvidia-smi` 时采样整块 NVIDIA GPU，可能包含后台进程。各引擎保留样本数、均值和峰值。汇总表分别列出编码和解码引擎单轮峰值的中位数。缺少计数器、驱动未公开某项或采样窗口过短时显示 `null`。
- 输入、字幕脚本、每个模式最近一次的成片都保存在结果目录中，可在画中画、转场和字幕时段核对画面。自定义输出目录可用来保留不同显卡的报告。

## 进一步降低 CPU 占用

先在同一设备上比较 layered/encode-only 与 layered/decode-with-filters。若硬解节省的 CPU 时间能抵消帧传输开销，含滤镜的工程可以启用该选项。若两者仍有明显的 CPU 开销，下一项值得单独测量的是缩放、RGBA 转换和逐层 overlay。把这些滤镜迁移到单个 GPU 后端还要处理不同设备的帧格式、透明度、转场边界和 libass 字幕，并逐帧比对结果。FFmpeg 说明了硬解后传回系统内存的代价。[FFmpeg 硬件加速选项](https://ffmpeg.org/ffmpeg.html#Advanced-Video-options)
