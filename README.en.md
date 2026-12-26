<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <a href="https://github.com/zJay26/zClip/releases/latest">
    <img src="./docs/icon/zClip.png" alt="zClip icon" width="144" />
  </a>
</p>

<h1 align="center">zClip</h1>

<p align="center"><strong>For the edits that should take minutes—not a full professional editing setup or a paywall at export.</strong></p>
<p align="center">zClip is a free, open-source video editor for Windows. Your media stays on your computer, and the everyday editing workflow stays short.</p>
<p align="center"><em>本地、离线、无订阅的 Windows 视频剪辑器。</em></p>

<p align="center">
  <a href="https://github.com/zJay26/zClip/releases/latest"><img src="https://img.shields.io/github/v/release/zJay26/zClip?style=flat-square" alt="Latest release" /></a>
  <a href="https://github.com/zJay26/zClip/releases"><img src="https://img.shields.io/github/downloads/zJay26/zClip/total?style=flat-square" alt="Total downloads" /></a>
  <a href="https://github.com/zJay26/zClip/actions/workflows/ci.yml"><img src="https://github.com/zJay26/zClip/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/github/license/zJay26/zClip?style=flat-square" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="https://github.com/zJay26/zClip/releases/download/v3.0.0/zClip.Setup.3.0.0.exe"><strong>Download for Windows</strong></a>
  ·
  <a href="#demo">Demo</a>
  ·
  <a href="#start-editing-in-three-steps">Get started</a>
</p>

> [!WARNING]
> The Windows installer for `v3.0.0` is not commercially code-signed. Windows may show an “Unknown publisher” or SmartScreen warning. Download only from this repository and verify it with `SHA256SUMS.txt`; see [First launch on Windows](#first-launch-on-windows).

## The problems zClip is built for

- **A small edit should not require a heavyweight setup.** Trim an intro, join a few clips, or add music without starting a large NLE and creating a full project first.
- **Export should not be the paywall.** zClip has no login, VIP quality tier, export quota, or subscription.
- **Private footage should stay private.** Media analysis, preview, and export happen locally instead of uploading your files to an online service.
- **The common path should be obvious.** Import, arrange, trim, and export without learning a course first.

## Who it is for

- Windows users editing lessons, meetings, screen recordings, game clips, or social media footage
- Creators who need quick trimming, joining, audio adjustments, or format conversion
- Anyone who prefers local processing for personal or work media
- Developers looking for a complete Electron + FFmpeg desktop project to study or extend

## Demo

<p align="center">
  <img src="./docs/demo/demo.webp" alt="zClip workflow demo" />
</p>

## Download

Current version: `3.0.0`. Supported platform: Windows 10/11 x64.

<p align="center">
  <a href="https://github.com/zJay26/zClip/releases/download/v3.0.0/zClip.Setup.3.0.0.exe">
    <img src="https://img.shields.io/badge/Download_for_Windows-6D5DFB?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" />
  </a>
</p>

- [Read the release notes](https://github.com/zJay26/zClip/releases/tag/v3.0.0)
- [Download SHA-256 checksums](https://github.com/zJay26/zClip/releases/download/v3.0.0/SHA256SUMS.txt)
- [Check the signing status](https://github.com/zJay26/zClip/releases/download/v3.0.0/SIGNING_STATUS.txt)

## Start editing in three steps

1. Open zClip and drag video or audio into the window, or choose **Import media**.
2. Split, move, and trim clips on the timeline; adjust visuals, speed, volume, pitch, fades, or transitions as needed.
3. Choose **Export**, select a format and quality, and let your computer process the result.

Projects can be saved as `.zclip` files and reopened by double-clicking. Autosave, recent-project recovery, and missing-media relinking are included.

## What it can do

- Import multiple video and audio files into a multi-track timeline
- Split, copy, cut, paste, delete, undo, and redo
- Set canvas size, background, and FPS; position, scale, and rotate clips
- Adjust trim range, speed, volume, pitch, and audio fades
- Apply seven transitions and position footage directly in the preview
- Export the full timeline, selected clips, or a custom range with progress, speed, and ETA

### What is new in v3.0.0

- Add stills, independent titles, fixed masks, size-limited batch exports and preview proxies. External MCP clients can simulate edits and inspect composited frames.
- Existing v1 projects open in 3.0. New saves use v2. Use Save As to retain a copy for older versions.
- Native menus, file pickers and export presets follow the interface language.
- H.264 exports show the active encoder and fallback status. Eligible single clips can use hardware decoding and encoding. Filtered timelines can opt into hardware decoding while keeping CPU compositing.

### Updating zClip

Open **Software updates** in Settings. On first launch, or when a check is overdue, zClip checks after about 10 seconds; subsequent checks run every six hours while the app is open. It does not wake or connect when closed. Uncheck **Automatically check every 6 hours** to disable scheduled checks; manual checks remain available.

Use **Choose…** to select the download directory, then **Download update**. Each installer is saved in its own subfolder. Closing the panel allows downloading to continue; use **Cancel download** to stop. Only **Quit and install** starts the normal Windows installer, after confirming any unsaved project. You can keep editing and update later. Downloaded installers remain on disk and can also be opened manually after restarting the app.

Update checks only contact this repository's GitHub Releases and installer assets. No media or projects are uploaded, and editing and exporting remain available offline. Versions 2.7.0 and earlier need one manual installation from Releases before this feature becomes available.

## Editing and batch export

- Imports append to the same track by default. Add PNG, JPEG, BMP or WebP stills (5 seconds by default), position independent titles, and apply a fixed mosaic or blur rectangle per clip. Split a clip to limit a mask to part of the shot.
- Choose auto, 540p, 720p or compatibility-only preview proxies in Settings. Exports always use original media.
- Fill export ranges from clips or specify 1–100 intervals. Each output includes all layers in that range. MP4, MOV, MKV and WebM support a per-file size cap, with one lower-bitrate retry and explicit failure if the output still exceeds the cap.

## AI Editing & MCP

To edit with Codex or another external client, enable the local server in **Settings → AI & MCP**, authorize folders and copy the client configuration. The in-app assistant is optional. Inspect the timeline, simulate edits and request composited frames before committing one undoable batch. Save an editable copy, export multiple versions and verify the results. See the [MCP workflow and examples](docs/agent-editing.md) (Chinese).

Press `Ctrl+K` to open the command bar. All six quick recipes work offline without an API key. Select a clip to cut silence and close gaps, split at scene cuts, normalize loudness to −14 LUFS, or append locally transcribed subtitles. You can also close timeline gaps and export the subtitle track as SRT. Each recipe that edits the timeline takes one Undo. For transcription, configure a local Whisper executable and model or a loopback transcription service in **Settings → AI & MCP**.

The natural-language assistant is off by default. Enable it on the same settings page, enter an OpenAI-compatible API base URL and a model that supports tools, then test the connection. Local Ollama and LM Studio can run without a key. Use `@playhead`, `@selected`, or `@clip:"filename"` in a prompt and press `Ctrl+Enter` to send it. Your configured endpoint receives the prompt, referenced context, and tool results, which can include transcripts or extracted frames.

To connect an external agent, enable the local MCP server separately and copy its client configuration from Settings. MCP and the in-app assistant share read-only mode, authorized folders, and activity history. Open **AI activity** to inspect edits, jump to their timeline positions, or undo.

## What it does not try to replace

zClip is designed for quick everyday editing. It is not currently aimed at professional color grading, complex compositing, multi-camera collaboration, plugin ecosystems, or cross-platform production. Premiere Pro, DaVinci Resolve, and other professional NLEs are better choices for those workflows.

## Export formats

- Video and animation: `mp4`, `mov`, `mkv`, `webm`, `gif`, `webp`
- Audio: `mp3`, `wav`, `flac`, `aac`, `opus`
- Resolution: original, 1080p, 720p, 480p
- Quality: ultra high, high, medium, low, ultra low, and custom

## First launch on Windows

The current installer does not have a commercial Authenticode certificate, so your browser or Windows SmartScreen may show a warning:

1. Confirm that the file came from the Releases page at `github.com/zJay26/zClip`.
2. Compare the installer SHA-256 with `SHA256SUMS.txt`.
3. If SmartScreen blocks it, select **More info**, confirm the app name is zClip, and choose **Run anyway**.

Unsigned does not mean malware was detected; it means Windows cannot verify a commercial publisher identity. Every release includes checksums, signing status, third-party notices, and an SBOM for independent verification.

## FAQ

<details>
<summary>Does zClip need an account or internet connection?</summary>

Editing and export work offline without an account. Downloading zClip or updates from GitHub and using an optional remote assistant require internet access.

</details>

<details>
<summary>Why does Windows warn me on first launch?</summary>

The installer does not yet use a paid commercial code-signing certificate. Download it from the official Release and verify its SHA-256; the signing state is published with every release.

</details>

<details>
<summary>Can I open older .zclip projects?</summary>

zClip 3.0 reads v1 projects and defaults missing frame rates to 30 FPS. New saves use schema v2. Use Save As to keep a copy for older readers.

</details>

<details>
<summary>Does it run on macOS or Linux?</summary>

The currently supported release target is Windows 10/11 x64. Other platforms do not yet have validated packages.

</details>

## Keyboard shortcuts

<details>
<summary>Show shortcut table</summary>

| Action | Shortcut |
| --- | --- |
| Import media / Export | `Ctrl/Cmd + I` / `Ctrl/Cmd + E` |
| Keyboard help | `F1` |
| Command bar / Send to AI assistant | `Ctrl+K` / `Ctrl+Enter` |
| Select all / Clear selection | `Ctrl/Cmd + A` / `Esc` |
| Previous / Next cut | `↑` / `↓` |
| Timeline start / end | `Home` / `End` |
| Delete and close gaps | `Shift + Delete` |
| New project | `Ctrl/Cmd + N` |
| Open project | `Ctrl/Cmd + O` |
| Save / Save as | `Ctrl/Cmd + S` / `Ctrl/Cmd + Shift + S` |
| Play / pause | `Space` or `K` |
| Seek backward / forward 5 seconds | `J` / `L` |
| Previous / next frame | `←` / `→` |
| Previous / next second | `Shift + ←` / `Shift + →` |
| Split at playhead | `C` |
| Copy / cut / paste | `Ctrl/Cmd + C` / `X` / `V` |
| Delete | `Backspace` or `Delete` |
| Undo / redo | `Ctrl/Cmd + Z` / `Ctrl/Cmd + Y` |

</details>

## For developers

### Requirements

- Node.js 22.13+ (22.x) or 24+
- npm 10+
- Windows 10/11 x64

```bash
npm install
npm run dev
```

Common validation commands:

```bash
npm run check
npm run pack:dir
npm run check:packaged
```

The stack is Electron, React, TypeScript, Zustand, Tailwind CSS, and hash-pinned FFmpeg/FFprobe 8.1.2. See the [architecture notes](./docs/architecture.md) for trust boundaries and the media pipeline.

## Join the project

- Found a bug? Use the [Bug report form](https://github.com/zJay26/zClip/issues/new/choose).
- Have an idea? Start a [Discussion](https://github.com/zJay26/zClip/discussions) or submit a feature request.
- Want to contribute code? Read [CONTRIBUTING.md](./CONTRIBUTING.md).
- Found a security issue? Do not open a public issue; read [SECURITY.md](./SECURITY.md).
- Curious about priorities? See [ROADMAP.md](./ROADMAP.md).

If zClip saved you time, consider giving the repository a Star. It helps other people with the same “small edit, big tool” problem find it.

## License

[MIT](./LICENSE) © zJay26
