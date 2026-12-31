# Changelog

All notable changes to zClip are documented in this file.

## [Unreleased]

## [3.1.0] - 2026-12-31

### Added

- Crop video clips and stills with eight handles, aspect presets, pixel inputs and keyboard nudges ([#11](https://github.com/zJay26/zClip/issues/11)).
- Keep the current canvas or resize the project to the selection in one undoable edit. Apply the same source region in previews, ordinary exports and batch exports.
- Support source-pixel crop operations via MCP and check crop editing in the packaged Windows workflow.

### Changed

- Refresh the packaging dependency pins for js-yaml, tar, semver and minimatch.

## [3.0.0] - 2026-12-26

### Added

- Support still images, draggable titles, fixed mosaic and blur regions, and selectable playback proxies.
- Export multiple timeline ranges to new files and enforce optional file size limits for MP4, MOV, MKV and WebM.
- Let MCP clients discover authorized media, inspect the timeline, simulate and preview edits, cut multiple ranges, check document revisions, save checkpoints, queue renders and verify output files.
- Read schema v1 and save v2 with clip-bound caption timing. Preserve pending drafts, effects on merge, and transition timing across range boundaries.
- Index timeline, subtitle and transition lookups, virtualize long caption lists and share immutable history across undo steps.

- Add a welcome screen with recent projects (open or remove from the list) and a three-step quick start when there are none.
- Add a Settings dialog (`Ctrl+,`) that gathers theme, language, media cache, software updates, the shortcut reference and About. The theme can now follow the system setting.
- Add preview loop playback, a preview-only volume and mute control, composition guides, fullscreen preview (`F`) and a clickable timecode that jumps to a typed time.
- Add a timeline snapping toggle (`S`), zoom in/out buttons, delete / ripple-delete / close-gaps toolbar actions, a time bubble while scrubbing, and icons, shortcuts and grouping in the clip context menu.
- Add "Show in folder" to the export-complete notification. The main process only reveals the file it just wrote; the renderer never supplies a path.

### Changed

- Redesign the interface: floating cards, larger radii, a gradient accent, refreshed dark and light palettes, and Chinese font fallbacks.
- Replace the native title bar with an integrated one; the system caption buttons remain and follow the theme.
- Rebuild the export dialog as a single non-scrolling layout with format tiles, segmented resolution / range / quality choices and a summary footer.
- Use one segmented control for mutually exclusive choices (fit, rotation, canvas ratio, frame rate, presets) instead of rows of filled buttons. Sliders reset on double-click and their number fields step with the arrow keys.
- Replace native confirmation prompts for New project and Clear cache with in-app dialogs.
- Dialogs focus their surface on open, so opening one with the mouse no longer paints a focus ring on the first button; `Tab` still enters the dialog.

### Fixed

- Fix inspector sliders painting their fill across the whole 24px hit area instead of the 4px track.
- Keep timeline clip labels readable over thumbnails and waveforms in the light theme.

## [2.10.2] - 2026-12-02

- Match exported transition frames to preview timing, including excerpts starting inside a transition.
- Move and trim subtitles when closing timeline gaps or ripple-deleting clips.

## [2.10.1] - 2026-12-01

- Preserve clip links, mute settings and transitions during editing, and protect newer edits during asynchronous project operations.
- Fix media previews, cache rebuilding, audio range and GIF exports. Reduce export setup time for transition-heavy timelines.

## [2.10.0] - 2026-11-30

- Native menus, file pickers and export presets follow the interface language.
- H.264 exports show the active encoder and fallback status. Eligible single clips can use hardware decoding and encoding. Filtered timelines can opt into hardware decoding while keeping CPU compositing.

## [2.9.0] - 2026-11-28

- Add offline manual subtitle editing, timed previews and caption burn-in for timeline, selection and range exports. Existing schema v1 projects remain compatible.

## [2.7.0] - 2026-09-07

### Added

- Add delete-and-close-gaps (`Shift+Delete`) and close-all-gaps actions. Only time empty across every track is removed, so audio/video stays synchronized.
- Add select-all, clear-selection, previous/next cut and timeline start/end navigation, import/export shortcuts, and a bilingual `F1` shortcut guide.

### Fixed

- Preserve copied transitions, audio fades, links and track availability when pasting clips, with independent IDs and complete undo/redo.
- Allow empty projects to be saved and recovered after deleting all clips; stop playback and clamp the playhead after deletion.
- Coalesce repeated saves, include edits made while the save picker is open, and prevent stale save completions from changing another project. Keep newer edits dirty and prevent Save and Exit from discarding them.
- Recover from export picker/IPC exceptions, reject invalid ranges, ignore unrelated merge events, and retain the export lock until cancellation cleanup settles.
- Keep input focus when dialogs update, preserve native text-editing shortcuts, and improve keyboard focus trapping.
- Make Fit update at unchanged zoom levels and support multi-hour timelines and horizontal trackpad scrolling.
- Reject project files larger than the supported read limit before replacing existing project or autosave files.

### Changed

- Avoid repeated full clip scans when deleting linked selections; use sorted intervals and prefix sums for gap remapping.
- Refresh compatible dependency versions and resolve all four dependency-audit findings present in the previous lockfile.
- Extend packaged UI verification to editing shortcuts, theme/language help, copy/paste, history, ripple deletion, and saving an empty project.

## [2.6.0] - 2026-08-12

### Changed

- Rework ordinary-cut and transition playback, transition selection/drop feedback, and duration-preserving effect replacement.
- Speed up sequential/high-speed exports, bounded input seeking, GIF/WebP/VP9 and wipe transitions; probe hardware encoders with software fallback.

### Fixed

- Stop detached and deleted audio from continuing through a video's embedded stream.
- Normalize transition constraints after moving, trimming, changing speed, deleting clips and restoring projects.

## [2.5.1] - 2026-08-11

### Changed

- Make timeline clip dragging smoother by coalescing pointer updates and reducing unnecessary store subscriptions and history pressure.
- Strengthen the selected-clip treatment and route timeline keyboard actions consistently after timeline interaction.
- Refresh the zClip brand icon across the Windows application, packaged resources, documentation, demos, and repository preview assets.
- Enlarge and center the README icon while linking it directly to the latest release.

### Fixed

- Show `LINKED` for linked clips and `UNLINKED` for unlinked clips, and allow imported linked video/audio pairs to be unlinked reliably.
- Pause playback and reset the play control when an audio-only timeline reaches its end.
- Prevent inspector controls from retaining Space/Delete handling after a clip is selected on the timeline.
- Harden project-file replacement and cache cleanup behavior around missing, stale, or locked paths.

### Tests

- Add regression coverage for audio-only playback completion, timeline keyboard routing, linked-clip interactions, control subscriptions, store notifications, project files, and cache cleanup.

## [2.5.0] - 2026-08-02

### Added

- Add persistent dark/light themes and Chinese/English interface switching without changing project files.
- Add project FPS controls, direct preview positioning with pointer/keyboard input, project open/save shortcuts, missing-media relinking, and safe Save/Discard/Cancel shutdown handling.
- Add `.zclip` file association and a renderer-ready handshake for reliable OS/second-instance opening.
- Add pinned FFmpeg/FFprobe 8.1.2 preparation with archive and per-binary SHA-256 verification, source metadata, native capability checks, release checksums, and CycloneDX SBOM generation.
- Add tag-based Windows release automation and real FFmpeg integration coverage for all export formats, all seven transitions, and independent audio speed/pitch/volume processing.
- Add Chinese-first and English READMEs, real interface demos, repository contribution guides, Issue Forms, a roadmap, support guidance, and community templates.

### Changed

- Compile distinct transition effects, video fades, canvas transforms, project FPS, range remapping, deduplicated media inputs, high-quality Rubber Band pitch shifting, and bounded audio mixing into timeline exports.
- Write exports and project files through verified, synchronized temporary files before replacing destinations; project saves also retain a backup.
- Stream preview audio instead of decoding whole files in renderer memory, cap retained controllers and native job concurrency, virtualize off-screen timeline content, and bound metadata/preview caches.
- Upgrade Electron and renderer dependencies within their compatible release lines and reduce the packaged native dependency tree.

### Security

- Enforce sandbox/context isolation, strict CSP, deny-by-default permissions/navigation, trusted-main-frame IPC, schema/resource limits, and capability-based media/project/export paths.
- Serve packaged renderer assets through a traversal-resistant `zclip-app://` allowlist instead of privileged `file://` loading; enable hardened Electron fuses and ASAR integrity validation.
- Pin GitHub Actions to immutable commits, fail partially configured signing credentials, and verify every release as either Authenticode `Valid` or explicitly `NotSigned`.
- Validate real paths, supported stream types, output/source identity, FFprobe output size/time, and native binary hashes before use.

### Fixed

- Prevent canceled exports from committing during verification and wait for native child-process shutdown on application exit.
- Preserve existing export destinations on failure, avoid source-file overwrite aliases, and verify the expected output stream before commit.
- Correct portrait geometry, transform coordinate scaling, transition rendering, orphan-video audio, audio fades after range slicing, and project frame stepping.
- Prevent conditional React Hook ordering, stale open-file events, dirty-state changes from playback metadata, unbounded audio element retention, and stale proxy/project-path mutations.

## [2.4.0] - 2026-07-29

### Added

- Add `ultra_high` and `ultra_low` export quality presets alongside the existing high, medium, low, and custom options.
- Apply format-aware quality controls to every supported video, animated-image, and audio export format.
- Expand custom export controls for VP9 speed, WebP compression, GIF palettes and dithering, and WAV/FLAC sample rate, bit depth, and compression.

### Changed

- Make high quality the default export preset.
- Show the effective encoding parameters for each format and place format selection before quality selection.
- Share one quality-profile definition between the export UI and both FFmpeg export paths.

### Tests

- Add profile-matrix coverage and real bundled-FFmpeg export checks for all eleven supported formats.

## [2.3.0] - 2026-07-21

### Fixed

- Restore reliable MP3 and other local-media playback, including initial playback and seeking before metadata is ready.
- Ensure Windows title-bar and taskbar close requests fully exit the application.

### Changed

- Serve authorized local media through the dedicated `local-media://media` protocol with range-response support.
- Refine timeline track layout, zoom behavior, clip blocks, transitions, and audio-fade rendering.
- Add regression coverage for local-media responses and timeline track layout.

## [2.2.1] - 2026-07-16

### Fixed

- Ensure the Windows title-bar close button and taskbar "Close window" action fully exit zClip.

## [2.2.0] - 2026-07-16

### Added

- Project files (`.zclip`), recent-project management, and autosave recovery.
- Canvas settings plus clip transform controls for position, scale, and rotation.
- Video transitions and per-clip audio fades.
- Expanded export controls for timeline, selection, or custom ranges, with custom encoding options and progress/ETA feedback.
- Media metadata handling, cache/job management, project validation, IPC/media access safeguards, and a Windows CI workflow.

### Changed

- Refined the timeline, preview, inspector, toolbar, and export workflow.
- Updated the desktop toolchain to Electron 43, electron-vite 5, Vite 7, and Vitest 4.
- The Windows installer artifact is now consistently named `zClip.Setup.<version>.exe`.

[2.2.0]: https://github.com/zJay26/zClip/compare/v2.1.0...v2.2.0
[2.2.1]: https://github.com/zJay26/zClip/compare/v2.2.0...v2.2.1
[2.3.0]: https://github.com/zJay26/zClip/compare/v2.2.1...v2.3.0
[2.4.0]: https://github.com/zJay26/zClip/compare/v2.3.0...v2.4.0
[2.5.0]: https://github.com/zJay26/zClip/compare/v2.4.0...v2.5.0
[2.5.1]: https://github.com/zJay26/zClip/compare/v2.5.0...v2.5.1
[3.1.0]: https://github.com/zJay26/zClip/compare/v3.0.0...v3.1.0
[Unreleased]: https://github.com/zJay26/zClip/compare/v3.1.0...HEAD
