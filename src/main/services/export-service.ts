// ============================================================
// Export Service — 执行导出任务，管理进度与取消
// ============================================================

import { BrowserWindow } from 'electron'
import type {
  AudioFadeSegment, MediaInfo, MediaOperation, ExportOptions, SubtitleCue, SubtitleStyle,
  ExportAcceleration, ExportPipeline, ProjectSettings, ResolutionPreset, TimelineClip, TimelineTransition
} from '../../shared/types'
import { IPC_CHANNELS } from '../../shared/types'
import {
  DEFAULT_SUBTITLE_STYLE, getSoftSubtitleCodec, serializeAss, serializeSrt, serializeVtt, sliceAndShiftSubtitles
} from '../../shared/subtitle-utils'
import { getVisibleDurationFromOps } from '../../shared/timeline-utils'
import { sliceTimelineForRange } from '../../shared/timeline-render-plan'
import { getEffectiveTimelineAudioClips } from '../../shared/audio-utils'
import { isImagePath } from '../../shared/media-formats'
import { applyTargetSize, retryTargetSize } from '../../shared/target-size'
import { probe, runFFmpeg, terminateProcess, type FFmpegProgress } from './ffmpeg'
import { publishNewFile } from './publish-new-file'
import { buildFFmpegArgs } from './media-engine'
import { resolveExportEncodingOptions } from './export-quality'
import {
  buildTimelineFFmpegArgs, isAudioFormat, resolveCanvasSize, resolveProjectFrameRate,
  resolveOutputSize, type SubtitleExportFile
} from './timeline-compiler'
import type { ChildProcess } from 'child_process'
import fs from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import os from 'os'
import { authorizeMediaPath } from '../security/media-access'
import {
  detectPreferredH264Encoder,
  type H264EncoderKind
} from './hardware-encoder'

export { sliceTimelineForRange, buildTimelineFFmpegArgs, resolveOutputSize, resolveProjectFrameRate }

/** Resolution presets -> pixel dimensions */
const RESOLUTION_MAP: Record<ResolutionPreset, { w: number; h: number } | null> = {
  original: null,
  '1080p': { w: 1920, h: 1080 },
  '720p': { w: 1280, h: 720 },
  '480p': { w: 854, h: 480 }
}

let currentExportProcess: ChildProcess | null = null
let currentExportCancelled = false
let currentExportAbortController: AbortController | null = null
let currentExportSettled: Promise<void> | null = null
let timelineJob: { cancelled: boolean; settled: Promise<void> } | null = null
const ETA_HISTORY_SIZE = 6

function formatEta(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds))
  if (safe <= 0) return '即将完成'
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const secs = safe % 60

  if (hours > 0) {
    return `${hours}小时${minutes}分${secs}秒`
  }
  if (minutes > 0) {
    return `${minutes}分${secs}秒`
  }
  return `${secs}秒`
}

function calcEtaFromMediaRate(totalDuration: number, currentTime: number, elapsed: number): number | null {
  if (!Number.isFinite(totalDuration) || totalDuration <= 0) return null
  if (!Number.isFinite(currentTime) || currentTime <= 0.05) return null
  if (!Number.isFinite(elapsed) || elapsed <= 0.3) return null

  const mediaPerSecond = currentTime / elapsed
  if (!Number.isFinite(mediaPerSecond) || mediaPerSecond <= 0) return null

  const remaining = Math.max(0, totalDuration - currentTime)
  if (remaining <= 0.2) return 0
  const eta = remaining / mediaPerSecond
  return Number.isFinite(eta) ? eta : null
}

function calcEtaFromPercent(percent: number, elapsed: number): number | null {
  if (!Number.isFinite(percent) || percent <= 0.05 || percent >= 100) return null
  if (!Number.isFinite(elapsed) || elapsed <= 0.3) return null
  const eta = elapsed * (100 - percent) / percent
  return Number.isFinite(eta) ? eta : null
}

function clampEta(etaSeconds: number | null): number | null {
  if (etaSeconds === null) return null
  if (!Number.isFinite(etaSeconds) || etaSeconds < 0 || etaSeconds > 604800) return null
  return etaSeconds
}

function smoothEta(history: number[], etaSeconds: number): number {
  history.push(etaSeconds)
  if (history.length > ETA_HISTORY_SIZE) {
    history.shift()
  }
  const sorted = [...history].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

function buildEta(
  totalDuration: number,
  currentTime: number,
  startedAt: number,
  percent: number,
  etaHistory: number[],
  lastEtaRef: { value: string }
): string {
  if (percent >= 99.6) return '即将完成'
  const elapsed = (Date.now() - startedAt) / 1000

  const etaPrimary = clampEta(calcEtaFromMediaRate(totalDuration, currentTime, elapsed))
  const etaFallback = clampEta(calcEtaFromPercent(percent, elapsed))
  const etaRaw = etaPrimary ?? etaFallback
  if (etaRaw === null) return lastEtaRef.value

  const etaStable = smoothEta(etaHistory, etaRaw)
  if (etaStable <= 1.2) return '即将完成'
  const etaText = formatEta(etaStable)
  lastEtaRef.value = etaText
  return etaText
}

export function describeExportPipeline(args: string[], stream: 'video' | 'audio', format: ExportOptions['format'],
  reason?: ExportPipeline['reason']): ExportPipeline | undefined {
  const codecIndex = args.indexOf(stream === 'video' ? '-c:v' : '-c:a')
  const encoder = codecIndex >= 0 ? args[codecIndex + 1] : format === 'gif' ? 'gif' : undefined
  if (!encoder) return
  const accelIndex = args.indexOf('-hwaccel')
  const accel = accelIndex >= 0 ? args[accelIndex + 1] : undefined
  const decoder = stream === 'audio' ? 'none' :
    accel === 'cuda' || accel === 'qsv' || accel === 'd3d11va' ? accel : 'software'
  const filterIndex = args.includes('-vf') ? args.indexOf('-vf') : args.indexOf('-filter_complex')
  const graph = filterIndex >= 0 ? args[filterIndex + 1] : ''
  const pixelFilters = stream === 'video' && Boolean(graph) && (decoder === 'software' || graph.includes('hwdownload'))
  return { encoder, decoder, pixelFilters, reason }
}
interface ExportJobOptions {
  encodeOnlyArgs?: string[]
  acceleration?: ExportAcceleration
  maxBytes?: number
  exclusive?: boolean
  expectAudio?: boolean
  expectSubtitles?: boolean
  prepass?: {
    args: string[]
    duration: number
    outputPath: string
    progressWeight: number
  }
  fallbackArgs?: string[]
  cleanupPaths?: string[]
}

export async function runExportJob(
  args: string[],
  duration: number,
  outputPath: string,
  win: BrowserWindow,
  expectedStreamKind: 'video' | 'audio',
  format: ExportOptions['format'],
  options: ExportJobOptions = {}
): Promise<void> {
  if (currentExportProcess || currentExportSettled) {
    throw new Error('已有导出任务正在运行')
  }

  let pipeline: ExportPipeline | undefined
  let startedAt = Date.now()
  const etaHistory: number[] = []
  const lastEtaRef = { value: '' }
  const onProgress = (progress: FFmpegProgress, offset: number, span: number, starting = false): void => {
    if (win.isDestroyed()) return
    const mappedPercent = offset + progress.percent * span / 100
    const normalizedPercent = Math.round(mappedPercent * 100) / 100
    const mappedTime = duration * normalizedPercent / 100
    win.webContents.send(IPC_CHANNELS.EXPORT_PROGRESS, {
      percent: normalizedPercent,
      currentTime: mappedTime,
      speed: progress.speed,
      ...(pipeline && { pipeline, starting }),
      eta: buildEta(duration, mappedTime, startedAt, normalizedPercent, etaHistory, lastEtaRef)
    })
  }

  const extension = path.extname(outputPath)
  const tempPath = path.join(
    path.dirname(outputPath),
    `.${path.basename(outputPath, extension)}.${randomUUID()}.partial${extension}`
  )
  const withOutputPath = (sourceArgs: string[], expectedPath: string, actualPath: string): string[] => {
    const next = [...sourceArgs]
    if (next[next.length - 1] !== expectedPath) throw new Error('导出命令的输出路径不一致')
    next[next.length - 1] = actualPath
    return next
  }
  let actualArgs = args
  const verificationController = new AbortController()
  let resolveSettled!: () => void
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve
  })
  currentExportCancelled = false
  currentExportAbortController = verificationController
  currentExportSettled = settled

  const runStage = async (
    stageArgs: string[],
    stageDuration: number,
    progressOffset: number,
    progressSpan: number
  ): Promise<void> => {
    verificationController.signal.throwIfAborted()
    const launched = runFFmpeg(
      stageArgs,
      stageDuration,
      (progress) => onProgress(progress, progressOffset, progressSpan)
    )
    currentExportProcess = launched.process
    try {
      if (pipeline) onProgress({ percent: 0, time: 0, speed: '' }, progressOffset, progressSpan, true)
      await launched.promise
    } finally {
      if (currentExportProcess === launched.process) currentExportProcess = null
    }
  }

  try {
    const prepassWeight = Math.max(0, Math.min(80, options.prepass?.progressWeight ?? 0))
    if (options.prepass) {
      await fs.unlink(options.prepass.outputPath).catch(() => {})
      await runStage(options.prepass.args, options.prepass.duration, 0, prepassWeight)
      const paletteStat = await fs.stat(options.prepass.outputPath)
      if (!paletteStat.isFile() || paletteStat.size <= 0) throw new Error('GIF 调色板生成失败')
      if (currentExportCancelled) return
    }

    const attempts: { args: string[]; reason?: ExportPipeline['reason'] }[] = [{ args }]
    if (options.encodeOnlyArgs) attempts.push({ args: options.encodeOnlyArgs, reason: 'decode-retry' })
    if (options.fallbackArgs) attempts.push({ args: options.fallbackArgs, reason: 'encoder-retry' })
    for (let index = 0; index < attempts.length; index++) {
      const attempt = attempts[index]
      if (currentExportCancelled) return
      pipeline = describeExportPipeline(attempt.args, expectedStreamKind, format, attempt.reason)
      if (pipeline?.encoder === 'libx264' && !pipeline.reason) {
        pipeline.reason = options.acceleration === 'software' ? 'software-requested' : 'unavailable'
      }
      if (index > 0) {
        startedAt = Date.now()
        etaHistory.length = 0
        lastEtaRef.value = ''
      }
      actualArgs = withOutputPath(attempt.args, outputPath, tempPath)
      try {
        await runStage(actualArgs, duration, prepassWeight, 100 - prepassWeight)
        break
      } catch (error) {
        if (currentExportCancelled || index === attempts.length - 1) throw error
        await fs.unlink(tempPath).catch(() => {})
      }
    }
    if (currentExportCancelled) {
      return
    }
    let stat = await fs.stat(tempPath)
    if (options.maxBytes && stat.size > options.maxBytes && !currentExportCancelled) {
      const retry = retryTargetSize(actualArgs, stat.size, options.maxBytes)
      if (retry) {
        await runStage(retry, duration, 0, 100)
        if (currentExportCancelled) return
        stat = await fs.stat(tempPath)
      }
    }
    if (options.maxBytes && stat.size > options.maxBytes) {
      throw new Error('输出超出目标大小，请降低分辨率或提高大小上限')
    }
    if (!stat.isFile() || stat.size <= 0) throw new Error('导出文件为空')
    const metadata = await probe(tempPath, {
      timeoutMs: 30_000,
      signal: verificationController.signal
    })
    if (
      !Array.isArray(metadata.streams) ||
      !metadata.streams.some((stream) =>
        stream && typeof stream === 'object' &&
        (stream as Record<string, unknown>).codec_type === expectedStreamKind
      )
    ) {
      throw new Error(`导出文件没有预期的${expectedStreamKind === 'video' ? '视频' : '音频'}流`)
    }
    if (currentExportCancelled) {
      await fs.unlink(tempPath).catch(() => {})
      return
    }
    const kinds = new Set(metadata.streams.map(stream => (stream as { codec_type?: string })?.codec_type))
    if (options.expectAudio && !kinds.has('audio')) throw new Error('导出文件缺少预期音轨')
    if (options.expectSubtitles && !kinds.has('subtitle')) throw new Error('导出文件缺少预期字幕轨')
    await commitExportOutput(tempPath, outputPath, options.exclusive, verificationController.signal)
    authorizeMediaPath(outputPath)
    if (!currentExportCancelled && !win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.EXPORT_COMPLETE, outputPath, pipeline)
    }
  } catch (error) {
    if (currentExportCancelled) {
      return
    }
    const message = formatExportError(error, format)
    if (!win.isDestroyed()) {
      win.webContents.send(IPC_CHANNELS.EXPORT_ERROR, message)
    }
    throw new Error(message)
  } finally {
    await fs.unlink(tempPath).catch(() => {})
    await Promise.all((options.cleanupPaths || []).map((cleanupPath) => fs.unlink(cleanupPath).catch(() => {})))
    if (currentExportSettled === settled) {
      currentExportProcess = null
      currentExportAbortController = null
      currentExportSettled = null
    }
    currentExportCancelled = false
    resolveSettled()
  }
}

export async function commitExportOutput(
  tempPath: string, outputPath: string, exclusive = false, signal?: AbortSignal
): Promise<void> {
  const backupPath = `${outputPath}.${randomUUID()}.bak`
  let hasBackup = false
  try {
    // Windows rejects FlushFileBuffers for a read-only handle. Open the
    // completed temporary file read/write so the durability barrier works on
    // every supported platform before we replace the visible destination.
    const handle = await fs.open(tempPath, 'r+')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    signal?.throwIfAborted()
    if (exclusive) return publishNewFile(tempPath, outputPath, signal)
    try {
      await fs.copyFile(outputPath, backupPath)
      hasBackup = true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    signal?.throwIfAborted()
    await fs.rename(tempPath, outputPath)
    if (hasBackup) await fs.unlink(backupPath).catch(() => {})
  } catch (error) {
    if (hasBackup) {
      const outputExists = await fs.stat(outputPath).then(() => true).catch(() => false)
      if (!outputExists) await fs.rename(backupPath, outputPath).catch(() => {})
      else await fs.unlink(backupPath).catch(() => {})
    }
    throw error
  }
}

/**
 * Start an export job. Progress is sent to the renderer via IPC events.
 */
export async function startExport(
  mediaInfo: MediaInfo,
  operations: MediaOperation[],
  exportOptions: ExportOptions,
  win: BrowserWindow,
  subtitles: SubtitleCue[] = [],
  subtitleStyle?: SubtitleStyle,
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  if (exportOptions.targetSizeMB !== undefined || exportOptions.range || isImagePath(mediaInfo.filePath) ||
    (mediaInfo.hasVideo && (operations.some(op => op.enabled && (op.type === 'privacy' || op.type === 'crop')) ||
      (subtitles.length && !isAudioFormat(exportOptions.format))))) {
    const clip: TimelineClip = { id: 'source', groupId: 'source', track: mediaInfo.hasVideo ? 'video' : 'audio', trackIndex: 0,
      startTime: 0, duration: mediaInfo.duration, filePath: mediaInfo.filePath, mediaInfo }
    return startTimelineExport([clip], { [clip.id]: operations }, exportOptions, win, [], [], subtitles, subtitleStyle, signal)
  }
  const resolution = RESOLUTION_MAP[exportOptions.resolution]
  const encoding = resolveExportEncodingOptions(exportOptions)

  // Calculate effective duration for progress tracking
  const duration = getVisibleDurationFromOps(mediaInfo.duration, operations)
  const h264Encoder = exportOptions.acceleration !== 'software' && mediaInfo.hasVideo && isH264Format(exportOptions.format)
    ? await detectPreferredH264Encoder()
    : 'software'
  const palettePath = exportOptions.format === 'gif'
    ? path.join(os.tmpdir(), `zclip-palette-${process.pid}-${randomUUID()}.png`)
    : null
  signal?.throwIfAborted()
  const compile = (encoder: H264EncoderKind, decodePolicy = exportOptions.acceleration,
    palette?: { mode: 'use' | 'generate'; palettePath: string }): string[] =>
    buildFFmpegArgs(mediaInfo.filePath, palette?.mode === 'generate' ? palette.palettePath : exportOptions.outputPath,
      operations, mediaInfo, { ...encoding, resolution, format: exportOptions.format, gifLoop: exportOptions.gifLoop,
        h264Encoder: encoder, decodePolicy, gifPalettePass: palette })
  const args = compile(h264Encoder, exportOptions.acceleration, palettePath ? { mode: 'use', palettePath } : undefined)
  const paletteArgs = palettePath ? compile('software', 'software', { mode: 'generate', palettePath }) : null
  if (timelineJob || currentExportSettled) throw new Error('已有导出任务正在运行')
  const abort = () => { void cancelExport() }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    await runExportJob(
      args,
      duration,
      exportOptions.outputPath,
      win,
      isAudioFormat(exportOptions.format) || !mediaInfo.hasVideo ? 'audio' : 'video',
      exportOptions.format,
      {
        acceleration: exportOptions.acceleration,
        encodeOnlyArgs: args.includes('-hwaccel') ? compile(h264Encoder, 'software') : undefined,
        fallbackArgs: h264Encoder !== 'software' ? compile('software') : undefined,
        ...(paletteArgs && palettePath
          ? {
            prepass: { args: paletteArgs, duration, outputPath: palettePath, progressWeight: 35 },
            cleanupPaths: [palettePath]
          }
          : {})
      }
    )
    signal?.throwIfAborted()
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

/**
 * Start a timeline export job with multiple clips/tracks.
 */
export async function startTimelineExport(
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>,
  exportOptions: ExportOptions,
  win: BrowserWindow,
  transitions: TimelineTransition[] = [],
  audioFades: AudioFadeSegment[] = [],
  subtitles: SubtitleCue[] = [],
  subtitleStyle: SubtitleStyle = DEFAULT_SUBTITLE_STYLE,
  signal?: AbortSignal,
  exclusive = false
): Promise<void> {
  signal?.throwIfAborted()
  const resolution = RESOLUTION_MAP[exportOptions.resolution]
  const audioOnlyFormat = isAudioFormat(exportOptions.format)
  const mode = exportOptions.subtitleMode ?? 'burn_in'
  const visibleCues = audioOnlyFormat ? [] : subtitles.filter(cue => cue.title || mode !== 'none')
  const sliced = sliceTimelineForRange(clips, operationsByClip, exportOptions.range, transitions, audioFades, visibleCues)
  const videoClips = clips.filter(clip => clip.track === 'video' && clip.mediaInfo.hasVideo)
  const timelineDuration = sliced.duration
  const hasAudio = getEffectiveTimelineAudioClips(sliced.clips).length > 0
  if (!Number.isFinite(timelineDuration) || timelineDuration <= 0.001) throw new Error('导出范围内没有有效时长')
  const cues = sliceAndShiftSubtitles(visibleCues, {
    startTime: sliced.startTime, endTime: sliced.startTime + timelineDuration
  })
  if (audioOnlyFormat ? !hasAudio : !videoClips.length && !cues.length) {
    throw new Error(audioOnlyFormat ? '导出范围内没有音频内容' : '导出范围内没有视频内容')
  }
  const encoding = resolveExportEncodingOptions(applyTargetSize(exportOptions, timelineDuration, hasAudio))
  // Resolve source dimensions and FPS before restricting the timeline. A
  // portrait clip in a landscape project must not change the output canvas.
  const canvas = resolveCanvasSize(videoClips, exportOptions.projectSettings)!
  const projectSettings: ProjectSettings = {
    canvas: { preset: 'custom', width: canvas.w, height: canvas.h,
      backgroundColor: exportOptions.projectSettings?.canvas.backgroundColor ?? '#000000' },
    frameRate: resolveProjectFrameRate(clips, exportOptions.projectSettings)
  }
  const outputSize = resolveOutputSize(videoClips, resolution, exportOptions.projectSettings)
  const codec = getSoftSubtitleCodec(exportOptions.format)
  if (mode === 'soft' && !codec) throw new Error(`${exportOptions.format.toUpperCase()} 不支持软字幕轨`)
  const palettePath = exportOptions.format === 'gif'
    ? path.join(os.tmpdir(), `zclip-palette-${process.pid}-${randomUUID()}.png`)
    : null
  const cleanupPaths: string[] = palettePath ? [palettePath] : []
  let subtitleFile: SubtitleExportFile | undefined
  async function compile(output: string, encoder: H264EncoderKind, paletteMode?: 'use' | 'generate', decodePolicy = exportOptions.acceleration) {
    const compiled = buildTimelineFFmpegArgs(
      sliced.clips, sliced.operationsByClip, output, outputSize, timelineDuration, sliced.transitions,
      sliced.audioFades, encoding, exportOptions.format, exportOptions.gifLoop, projectSettings,
      paletteMode && palettePath ? { mode: paletteMode, palettePath } : undefined, encoder, subtitleFile, sliced, decodePolicy
    )
    const { args, scriptPath } = await materializeFilterGraph(compiled)
    if (scriptPath) cleanupPaths.push(scriptPath)
    return args
  }
  if (timelineJob || currentExportSettled) throw new Error('已有导出任务正在运行')
  let settle!: () => void
  const job = { cancelled: false, settled: new Promise<void>(resolve => { settle = resolve }) }
  timelineJob = job
  const abort = () => { if (timelineJob === job) void cancelExport() }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    const h264Encoder = exportOptions.acceleration !== 'software' && !audioOnlyFormat && exportOptions.targetSizeMB === undefined && isH264Format(exportOptions.format)
      ? await detectPreferredH264Encoder()
      : 'software'
    signal?.throwIfAborted()
    if (job.cancelled) return
    async function writeCues(extension: 'ass' | 'vtt' | 'srt', items: SubtitleCue[]): Promise<string> {
      const filePath = path.join(os.tmpdir(), `zclip-subtitles-${randomUUID()}.${extension}`)
      const content = extension === 'ass' ? serializeAss(items, subtitleStyle, canvas.w, canvas.h)
        : extension === 'vtt' ? serializeVtt(items) : serializeSrt(items)
      const file = await fs.open(filePath, 'wx')
      cleanupPaths.push(filePath)
      try {
        await file.writeFile(content, 'utf8')
      } finally {
        await file.close()
      }
      return filePath
    }
    // Titles are visual elements even when exported captions are disabled or
    // muxed as a separate stream. Never duplicate title text into that stream.
    const captions = cues.filter(cue => !cue.title)
    if (mode === 'soft' && codec && captions.length) {
      const titles = cues.filter(cue => cue.title)
      subtitleFile = {
        mode, codec, filePath: await writeCues(codec === 'webvtt' ? 'vtt' : 'srt', captions),
        titleFilePath: titles.length ? await writeCues('ass', titles) : undefined
      }
    } else if (cues.length) {
      subtitleFile = { mode: 'burn_in', filePath: await writeCues('ass', cues) }
    }
    const args = await compile(exportOptions.outputPath, h264Encoder, palettePath ? 'use' : undefined)
    const paletteArgs = palettePath ? await compile(palettePath, 'software', 'generate') : undefined
    const fallbackArgs = h264Encoder !== 'software' ? await compile(exportOptions.outputPath, 'software') : undefined
    signal?.throwIfAborted()
    if (job.cancelled) return
    await runExportJob(
      args,
      timelineDuration,
      exportOptions.outputPath,
      win,
      audioOnlyFormat ? 'audio' : 'video',
      exportOptions.format,
      {
        acceleration: exportOptions.targetSizeMB ? 'software' : exportOptions.acceleration,
        encodeOnlyArgs: args.includes('-hwaccel') ? await compile(exportOptions.outputPath, h264Encoder, undefined, 'software') : undefined,
        fallbackArgs,
        exclusive,
        maxBytes: exportOptions.targetSizeMB === undefined ? undefined : Math.floor(exportOptions.targetSizeMB * 1e6),
        expectAudio: hasAudio && exportOptions.format !== 'gif' && exportOptions.format !== 'webp',
        expectSubtitles: subtitleFile?.mode === 'soft',
        ...(paletteArgs && palettePath
          ? {
            prepass: {
              args: paletteArgs,
              duration: timelineDuration,
              outputPath: palettePath,
              progressWeight: 35
            }
          }
          : {})
      }
    )
    signal?.throwIfAborted()
  } finally {
    signal?.removeEventListener('abort', abort)
    try {
      await Promise.all(cleanupPaths.map(file => fs.rm(file, { force: true })))
    } finally {
      timelineJob = null
      settle()
    }
  }
}

export async function materializeFilterGraph(
  args: string[],
  threshold = 8_000
): Promise<{ args: string[]; scriptPath: string | null }> {
  const filterIndex = args.indexOf('-filter_complex')
  if (filterIndex < 0 || typeof args[filterIndex + 1] !== 'string' || args[filterIndex + 1].length < threshold) {
    return { args, scriptPath: null }
  }
  const scriptPath = path.join(os.tmpdir(), `zclip-filter-${process.pid}-${randomUUID()}.txt`)
  await fs.writeFile(scriptPath, args[filterIndex + 1], { encoding: 'utf8', flag: 'wx' })
  const next = [...args]
  next.splice(filterIndex, 2, '-filter_complex_script', scriptPath)
  return { args: next, scriptPath }
}

/**
 * Cancel a running export
 */
export async function cancelExport(): Promise<void> {
  const process = currentExportProcess
  if (timelineJob) timelineJob.cancelled = true
  const settled = timelineJob?.settled ?? currentExportSettled
  if (!process && !settled) return
  currentExportCancelled = true
  currentExportAbortController?.abort()
  if (process) terminateProcess(process)
  if (!settled) return
  let timeout: NodeJS.Timeout | null = null
  const timeoutPromise = new Promise<void>((resolve) => {
    timeout = setTimeout(resolve, 10_000)
    timeout.unref()
  })
  await Promise.race([settled, timeoutPromise])
  if (timeout) clearTimeout(timeout)
}

export function formatExportError(
  error: unknown,
  format?: ExportOptions['format']
): string {
  if (!(error instanceof Error)) return 'Unknown export error'
  const message = error.message || ''
  if (/Unknown encoder|Encoder .* not found/i.test(message)) {
    return `当前 FFmpeg 缺少所需编码器，导出失败。${message}`
  }
  if (/Cannot allocate memory|Out of memory|return code -12|退出代码 4294967284/i.test(message)) {
    if (format === 'webp' || format === 'gif') {
      return `导出 ${format.toUpperCase()} 时内存不足。请缩短导出范围，或降低分辨率和动图帧率；较长内容建议改用 MP4 或 WebM。`
    }
    return '导出时内存不足。请关闭占用内存较高的程序，或降低导出分辨率后重试。'
  }
  return message
}

function isH264Format(format: ExportOptions['format']): boolean {
  return format === 'mp4' || format === 'mov' || format === 'mkv'
}
