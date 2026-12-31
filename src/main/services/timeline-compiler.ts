import type {
  AudioFadeSegment, MediaOperation, ExportOptions, ProjectSettings,
  TimelineClip, TimelineTransition, TransformParams, VolumeParams, PitchParams, FadeParams
} from '../../shared/types'
import { escapeFfmpegFilterPath, getSoftSubtitleCodec } from '../../shared/subtitle-utils'
import { compareVideoOverlayOrder, getClipTimelineRange } from '../../shared/timeline-utils'
import { getTimelineIndex } from '../../shared/timeline-index'
import { videoSpan, type VideoSpan, type TimelineRenderPlan } from '../../shared/timeline-render-plan'
import { isImagePath } from '../../shared/media-formats'
import type { TimelineTransitionTiming } from '../../shared/transition-utils'
import { getEffectiveTimelineAudioClips } from '../../shared/audio-utils'
import {
  getAudioCodecArgs, getGifPaletteOptions, resolveAnimatedImageFps, type ResolvedExportEncodingOptions
} from './export-quality'
import { buildAudioAdjustmentFilters } from './audio-filters'
import { H264_FRAME_FORMAT, getHardwareDecodeInputArgs, canDecodeH264Frames, getH264EncoderArgs, getVp9ParallelArgs, type H264EncoderKind } from './hardware-encoder'
import { cropFilter } from './crop-filter'
import { privacyFilter } from './privacy-filter'

const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  canvas: {
    preset: 'source',
    width: 1920,
    height: 1080,
    backgroundColor: '#000000'
  }
}

function getProjectSettings(settings?: ProjectSettings): ProjectSettings {
  return {
    ...DEFAULT_PROJECT_SETTINGS,
    ...(settings || {}),
    canvas: {
      ...DEFAULT_PROJECT_SETTINGS.canvas,
      ...(settings?.canvas || {})
    }
  }
}

export function resolveCanvasSize(
  videoClips: TimelineClip[],
  projectSettings?: ProjectSettings
): { w: number; h: number } | null {
  const settings = getProjectSettings(projectSettings)
  const first = videoClips
    .slice()
    .sort((a, b) => a.startTime - b.startTime || a.trackIndex - b.trackIndex || a.id.localeCompare(b.id))[0]
  if (settings.canvas.preset === 'source' && first) {
    // Odd-sized JPEG and PNG sources still need an even 4:2:0 output.
    return { w: Math.max(2, Math.ceil(first.mediaInfo.width / 2) * 2), h: Math.max(2, Math.ceil(first.mediaInfo.height / 2) * 2) }
  }

  const width = Math.max(16, Math.round(settings.canvas.width))
  const height = Math.max(16, Math.round(settings.canvas.height))
  return { w: Math.round(width / 2) * 2, h: Math.round(height / 2) * 2 }
}

export function resolveProjectFrameRate(clips: TimelineClip[], projectSettings?: ProjectSettings): number {
  const configured = projectSettings?.frameRate
  if (typeof configured === 'number' && Number.isFinite(configured)) {
    return Math.max(1, Math.min(240, configured))
  }
  const sourceFps = clips
    .filter((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo)
    .sort((a, b) => a.startTime - b.startTime || a.trackIndex - b.trackIndex || a.id.localeCompare(b.id))[0]
    ?.mediaInfo.fps
  return sourceFps && Number.isFinite(sourceFps) ? Math.max(1, Math.min(240, sourceFps)) : 30
}

export function resolveOutputSize(
  videoClips: TimelineClip[],
  resolution: { w: number; h: number } | null,
  projectSettings?: ProjectSettings
): { w: number; h: number } | null {
  const canvas = resolveCanvasSize(videoClips, projectSettings)
  if (!canvas) return null
  if (!resolution) return canvas
  const aspect = canvas.w / canvas.h
  const targetShortEdge = resolution.h
  const rawWidth = aspect >= 1 ? targetShortEdge * aspect : targetShortEdge
  const rawHeight = aspect >= 1 ? targetShortEdge : targetShortEdge / aspect
  return {
    w: Math.max(16, Math.round(rawWidth / 2) * 2),
    h: Math.max(16, Math.round(rawHeight / 2) * 2)
  }
}

function sanitizeColor(color: string | undefined): string {
  const value = color || '#000000'
  const match = value.match(/^#?([0-9a-fA-F]{6})$/)
  return match ? `0x${match[1]}` : '0x000000'
}

function getTransformParams(ops: MediaOperation[]): TransformParams {
  const op = ops.find((item) => item.type === 'transform' && item.enabled)
  return {
    fit: 'contain',
    scale: 1,
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 100,
    flipX: false,
    flipY: false,
    ...(op?.params as Partial<TransformParams> | undefined)
  }
}

// Inverse of transitionTimelineTimeToMediaTime. Each interval maps source
// timestamps to display timestamps continuously. Real handles advance at the
// normal speed and a limited source span stretches only within the effect.
function videoTimeFilters(span: VideoSpan): string[] {
  if (!span.head && !span.tail) return Math.abs(span.speedRate - 1) > 0.0001
    ? ['setpts=PTS-STARTPTS', 'setpts=PTS/' + span.speedRate] : ['setpts=PTS-STARTPTS']
  let expr = 'T/' + span.speedRate
  if (span.head && span.head.source > 0) {
    const { timeline, source } = span.head
    expr += `+min(T,${source})*(${timeline / source}-1/${span.speedRate})`
  }
  if (span.tail && span.tail.source > 0) {
    const { timeline, source } = span.tail
    const tailStart = Math.max(0, span.trimEnd - span.trimStart - source)
    expr += `+max(T-${tailStart},0)*(${timeline / source}-1/${span.speedRate})`
  }
  return ['settb=AVTB', 'setpts=PTS-STARTPTS', `setpts='(${expr})/TB'`]
}

function addVideoTransitionFilters(
  filters: string[],
  clip: TimelineClip,
  timings: TimelineTransitionTiming[],
  effectiveStart: number
): void {
  timings.forEach((timing) => {
    const { transition } = timing
    const localStart = timing.start - effectiveStart
    const localBoundary = timing.boundary - effectiveStart
    const localEnd = timing.end - effectiveStart
    const duration = localEnd - localStart
    if (duration <= 0.01) return
    if (transition.type === 'crossfade' && transition.rightClipId === clip.id) {
      // Right is overlaid after left. Fading only the right layer in yields
      // left*(1-progress) + right*progress without exposing the canvas.
      filters.push(
        `fade=t=in:st=${localStart.toFixed(3)}:d=${duration.toFixed(3)}:alpha=1`
      )
    } else if (
      (transition.type === 'fadeblack' || transition.type === 'fadewhite') &&
      transition.rightClipId === clip.id
    ) {
      // Keep the incoming frame transparent until the opaque matte covers the
      // cut, then reveal it immediately underneath the matte.
      filters.push(`fade=t=in:st=${localBoundary.toFixed(3)}:d=0.010:alpha=1`)
    } else if (transition.rightClipId === clip.id && (transition.type === 'wipeleft' || transition.type === 'wiperight')) {
      const progress = `clip((T-${localStart.toFixed(3)})/${duration.toFixed(3)},0,1)`
      const visible = transition.type === 'wipeleft'
        ? `gte(X/W,1-${progress})`
        : `lte(X/W,${progress})`
      // geq is one of FFmpeg's most expensive per-pixel filters. The incoming
      // clip is already extended to the transition start, so keep it transparent
      // before the wipe and only evaluate geq while the wipe is actually moving.
      // After localEnd the unmodified, fully opaque frames pass through.
      if (localStart > 0.001) {
        filters.push(`colorchannelmixer=aa=0:enable='lt(t,${localStart.toFixed(3)})'`)
      }
      filters.push(
        `geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(${visible},alpha(X,Y),0)':` +
        `enable='between(t,${localStart.toFixed(3)},${localEnd.toFixed(3)})'`
      )
    }
  })
}

function addVideoFadeFilters(
  filters: string[],
  ops: MediaOperation[],
  visibleDuration: number,
  startPadding = 0
): void {
  const fade = ops.find((item) => item.type === 'fade' && item.enabled)
  if (!fade) return
  const params = fade.params as FadeParams
  const fadeIn = Math.max(0, Math.min(params.fadeIn, visibleDuration))
  const fadeOut = Math.max(0, Math.min(params.fadeOut, visibleDuration))
  if (fadeIn > 0.01) filters.push(`fade=t=in:st=${startPadding.toFixed(3)}:d=${fadeIn.toFixed(3)}:alpha=1`)
  if (fadeOut > 0.01) {
    filters.push(`fade=t=out:st=${Math.max(0, startPadding + visibleDuration - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)}:alpha=1`)
  }
}

function buildVideoScaleFilters(
  transform: TransformParams,
  outputSize: { w: number; h: number }
): string[] {
  const filters: string[] = []
  const scaleFactor = Math.max(0.1, Math.min(transform.scale || 1, 8))
  const targetW = Math.max(16, Math.round(outputSize.w * scaleFactor))
  const targetH = Math.max(16, Math.round(outputSize.h * scaleFactor))

  if (transform.fit === 'stretch') {
    filters.push(`scale=${targetW}:${targetH}`)
  } else if (transform.fit === 'cover') {
    filters.push(`scale=${targetW}:${targetH}:force_original_aspect_ratio=increase`)
    filters.push(`crop=${targetW}:${targetH}`)
  } else {
    filters.push(`scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`)
  }

  if (transform.rotation === 90) filters.push('transpose=1')
  if (transform.rotation === 180) filters.push('hflip,vflip')
  if (transform.rotation === 270) filters.push('transpose=2')
  if (transform.flipX) filters.push('hflip')
  if (transform.flipY) filters.push('vflip')
  filters.push('setsar=1')
  filters.push('format=rgba')

  const opacity = Math.max(0, Math.min(transform.opacity, 100)) / 100
  if (opacity < 0.999) {
    filters.push(`colorchannelmixer=aa=${opacity.toFixed(4)}`)
  }

  return filters
}

function isDefaultSequenceTransform(transform: TransformParams): boolean {
  return transform.fit === 'contain' &&
    Math.abs(transform.scale - 1) < 0.0001 &&
    Math.abs(transform.x) < 0.0001 &&
    Math.abs(transform.y) < 0.0001 &&
    transform.rotation === 0 &&
    Math.abs(transform.opacity - 100) < 0.0001 &&
    !transform.flipX &&
    !transform.flipY
}

function buildSequenceScaleFilters(
  outputSize: { w: number; h: number },
  backgroundColor: string
): string[] {
  return [
    `scale=${outputSize.w}:${outputSize.h}:force_original_aspect_ratio=decrease:force_divisible_by=2`,
    `pad=${outputSize.w}:${outputSize.h}:(ow-iw)/2:(oh-ih)/2:color=${backgroundColor}`,
    'setsar=1',
    'format=yuv420p'
  ]
}

function canUseSequentialVideoFastPath(
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>,
  transitions: TimelineTransition[],
  outputSize: { w: number; h: number } | null,
  timelineDuration: number,
  audioOnlyFormat: boolean,
  projectSettings?: ProjectSettings
): boolean {
  if (audioOnlyFormat || !outputSize || transitions.length > 0) return false
  const videoClips = clips
    .filter((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo)
    .slice()
    .sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id))
  if (videoClips.length === 0) return false
  const trackIndex = videoClips[0].trackIndex
  const tolerance = 1 / Math.max(1, resolveProjectFrameRate(clips, projectSettings))
  let expectedStart = 0
  for (const clip of videoClips) {
    const ops = operationsByClip[clip.id] || []
    const fade = ops.find((operation) => operation.type === 'fade' && operation.enabled)
    const fadeParams = fade?.params as FadeParams | undefined
    const hasVisibleFade = Boolean(
      fadeParams && (fadeParams.fadeIn > 0.01 || fadeParams.fadeOut > 0.01)
    )
    const transform = getTransformParams(ops)
    if (isImagePath(clip.filePath)) return false
    if (clip.trackIndex !== trackIndex || hasVisibleFade || !isDefaultSequenceTransform(transform)) return false
    if (Math.abs(clip.startTime - expectedStart) > tolerance) return false
    expectedStart = clip.startTime + getClipTimelineRange(clip, operationsByClip).visibleDuration
  }
  return Math.abs(expectedStart - timelineDuration) <= tolerance
}

interface TimelineInputWindow {
  filePath: string
  seekStart: number
  seekEnd: number
  speedRate: number
  clips: TimelineClip[]
}

function buildTimelineInputWindows(
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>,
  effectiveAudioIds: Set<string>,
  audioOnlyFormat: boolean,
  spans: Map<string, VideoSpan>
): TimelineInputWindow[] {
  const relevant = clips.filter((clip) =>
    (!audioOnlyFormat && clip.track === 'video' && clip.mediaInfo.hasVideo) || effectiveAudioIds.has(clip.id)
  )
  const sorted = relevant.map(clip => {
    const range = getClipTimelineRange(clip, operationsByClip)
    const span = spans.get(clip.id)
    const trimStart = span ? Math.min(range.trimStart, span.trimStart) : range.trimStart
    const trimEnd = span ? Math.max(range.trimEnd, span.trimEnd) : range.trimEnd
    return { clip, range: { trimStart, trimEnd, speedRate: range.speedRate } }
  }).sort((a, b) => a.clip.filePath.localeCompare(b.clip.filePath) ||
    a.range.speedRate - b.range.speedRate || a.range.trimStart - b.range.trimStart || a.clip.id.localeCompare(b.clip.id))
  const windows: TimelineInputWindow[] = []
  for (const { clip, range } of sorted) {
    // Sorted by file, rate and start. No earlier window can overlap if the
    // last one doesn't. This avoids quadratic scans for many unique inputs.
    const last = windows[windows.length - 1]
    const candidate = last && last.filePath === clip.filePath &&
      Math.abs(last.speedRate - range.speedRate) < 0.0001 && range.trimStart <= last.seekEnd + 0.25
      ? last : undefined
    if (candidate) {
      candidate.seekStart = Math.min(candidate.seekStart, range.trimStart)
      candidate.seekEnd = Math.max(candidate.seekEnd, range.trimEnd)
      candidate.clips.push(clip)
    } else {
      windows.push({
        filePath: clip.filePath,
        seekStart: range.trimStart,
        seekEnd: range.trimEnd,
        speedRate: range.speedRate,
        clips: [clip]
      })
    }
  }
  return windows
}

function buildOverlayExpr(
  transform: TransformParams,
  clip: TimelineClip,
  timings: TimelineTransitionTiming[],
  outputSize: { w: number; h: number },
  logicalCanvas: { w: number; h: number }
): { x: string; y: string } {
  const x = Math.round((Number.isFinite(transform.x) ? transform.x : 0) * outputSize.w / logicalCanvas.w)
  const y = Math.round((Number.isFinite(transform.y) ? transform.y : 0) * outputSize.h / logicalCanvas.h)
  const baseX = `(W-w)/2${x >= 0 ? `+${x}` : x}`
  const timing = timings.find(({ transition }) =>
    transition.rightClipId === clip.id && (transition.type === 'slideleft' || transition.type === 'slideright')
  )
  let xExpression = baseX
  if (timing) {
    const progress = `min(max((t-${timing.start.toFixed(3)})/${timing.duration.toFixed(3)},0),1)`
    xExpression = timing.transition.type === 'slideleft'
      ? `${baseX}+(1-${progress})*W`
      : `${baseX}-(1-${progress})*W`
  }
  return {
    x: xExpression,
    y: `(H-h)/2${y >= 0 ? `+${y}` : y}`
  }
}

export type SubtitleExportFile =
  | { mode: 'burn_in'; filePath: string }
  | { mode: 'soft'; filePath: string; titleFilePath?: string; codec: NonNullable<ReturnType<typeof getSoftSubtitleCodec>> }

export function buildTimelineFFmpegArgs(
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>,
  outputPath: string,
  outputSize: { w: number; h: number } | null,
  timelineDuration: number,
  transitions: TimelineTransition[],
  audioFades: AudioFadeSegment[],
  encoding: ResolvedExportEncodingOptions,
  format: ExportOptions['format'],
  gifLoop?: ExportOptions['gifLoop'],
  projectSettings?: ProjectSettings,
  gifPalettePass?: { mode: 'generate' | 'use'; palettePath: string },
  h264Encoder: H264EncoderKind = 'software',
  subtitleFile?: SubtitleExportFile,
  plan?: TimelineRenderPlan,
  decodePolicy: ExportOptions['acceleration'] = 'auto'
): string[] {
  const args: string[] = ['-y']
  const audioOnlyFormat = isAudioFormat(format)
  const gifFormat = format === 'gif'
  const webpFormat = format === 'webp'
  const animatedImageFormat = gifFormat || webpFormat

  const workDuration = plan?.workDuration ?? timelineDuration
  const outputOffset = plan?.outputOffset ?? 0
  const timeline = getTimelineIndex(clips, operationsByClip, transitions)
  const spans = new Map<string, VideoSpan>()
  const fadesByClip = new Map<string, AudioFadeSegment[]>()
  for (const fade of audioFades) {
    const entries = fadesByClip.get(fade.clipId)
    if (entries) entries.push(fade)
    else fadesByClip.set(fade.clipId, [fade])
  }
  for (const clip of clips) {
    if (!audioOnlyFormat && clip.track === 'video' && clip.mediaInfo.hasVideo) {
      spans.set(clip.id, videoSpan(clip, operationsByClip, timeline))
    }
  }
  const inputs = clips
  const effectiveAudioIds = new Set(getEffectiveTimelineAudioClips(inputs).map((clip) => clip.id))
  const frameRate = resolveProjectFrameRate(clips, projectSettings)
  const animatedFps = animatedImageFormat
    ? resolveAnimatedImageFps(
        clips
          .filter((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo)
          .map((clip) => clip.mediaInfo.fps),
        encoding.animatedFps
      )
    : frameRate
  const sequentialVideoFastPath = canUseSequentialVideoFastPath(
    clips,
    operationsByClip,
    transitions,
    outputSize,
    workDuration,
    audioOnlyFormat,
    projectSettings
  )
  const videoInputs = inputs.filter(c => c.track === 'video' && c.mediaInfo.hasVideo)
  const burnSubtitles = subtitleFile?.mode === 'burn_in' || subtitleFile?.titleFilePath
  const decodeArgs = getHardwareDecodeInputArgs(h264Encoder)
  const canDecode = decodeArgs.length > 0 && decodePolicy !== 'software' && ['mp4', 'mkv', 'mov'].includes(format) &&
    videoInputs.length > 0 && videoInputs.every((clip) => canDecodeH264Frames(clip.mediaInfo))
  const singleVideo = videoInputs.length === 1 ? videoInputs[0] : undefined
  // Keep trim, PTS, FPS and all sound processing. Only bypass pixel operations
  // that are identities for this particular source, canvas and timeline.
  const directFrames = Boolean(canDecode && sequentialVideoFastPath && !burnSubtitles && singleVideo &&
    !operationsByClip[singleVideo.id]?.some(o => o.enabled && (o.type === 'crop' || o.type === 'privacy' || o.type === 'fade')) &&
    singleVideo.mediaInfo.sampleAspectRatio === '1:1' && singleVideo.mediaInfo.isVariableFrameRate === false &&
    singleVideo.mediaInfo.width === outputSize?.w && singleVideo.mediaInfo.height === outputSize?.h &&
    singleVideo.mediaInfo.width % 2 === 0 && singleVideo.mediaInfo.height % 2 === 0 &&
    getClipTimelineRange(singleVideo, operationsByClip).speedRate === 1)
  const downloadFrames = canDecode && !directFrames && decodePolicy === 'prefer-hardware-decode'
  const filterParts: string[] = []
  const videoSourceByClip = new Map<string, string>()
  const audioSourceByClip = new Map<string, string>()
  const inputSeekStartByClip = new Map<string, number>()
  let inputCount = 0
  const addInput = (file: string, start: number, end: number) => {
    if (isImagePath(file)) {
      // Pin the image2 demuxer (including WebP); looping a still from time
      // zero is equivalent to seeking it and avoids non-seekable inputs.
      args.push('-f', 'image2', '-pattern_type', 'none', '-loop', '1', '-framerate', String(frameRate))
    } else if (start > 0.000_001) {
      args.push('-ss', start.toFixed(6))
    }
    args.push('-t', Math.max(0.001, end - start).toFixed(6), '-i', file)
  }
  if (animatedImageFormat) {
    // A shared split source can retain decoded frames until every trimmed
    // consumer advances. With long/high-resolution sources this may exhaust
    // memory before the first WebP/GIF frame reaches the encoder. Animated
    // image exports have no audio, so give every visible video clip a bounded,
    // independently seeked input instead.
    inputs
      .filter((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo && !audioOnlyFormat)
      .forEach((clip) => {
        const inputIndex = inputCount
        inputCount += 1
        const range = spans.get(clip.id)!
        addInput(clip.filePath, range.trimStart, range.trimEnd)
        videoSourceByClip.set(clip.id, `${inputIndex}:v`)
        inputSeekStartByClip.set(clip.id, range.trimStart)
      })
  } else {
    const inputWindows = buildTimelineInputWindows(
      inputs,
      operationsByClip,
      effectiveAudioIds,
      audioOnlyFormat,
      spans
    )
    inputWindows.forEach((window) => {
      const inputIndex = inputCount
      inputCount += 1
      window.clips.forEach((clip) => inputSeekStartByClip.set(clip.id, window.seekStart))
      const videoConsumers = window.clips.filter((clip) =>
        clip.track === 'video' && clip.mediaInfo.hasVideo && !audioOnlyFormat
      )
      const audioConsumers = window.clips.filter((clip) => effectiveAudioIds.has(clip.id))
      if (videoConsumers.length && (directFrames || downloadFrames)) args.push(...decodeArgs)
      addInput(window.filePath, window.seekStart, window.seekEnd)
      let videoSource = String(inputIndex) + ':v'
      if (videoConsumers.length && downloadFrames) {
        videoSource = 'decoded' + inputIndex
        filterParts.push('[' + inputIndex + ':v]hwdownload,format=nv12[' + videoSource + ']')
      }
      if (videoConsumers.length > 1) {
        const labels = videoConsumers.map((_, index) => `srcv${inputIndex}_${index}`)
        filterParts.push(`[${videoSource}]split=${labels.length}${labels.map((label) => `[${label}]`).join('')}`)
        videoConsumers.forEach((clip, index) => videoSourceByClip.set(clip.id, labels[index]))
      } else if (videoConsumers.length === 1) {
        videoSourceByClip.set(videoConsumers[0].id, videoSource)
      }
      if (audioConsumers.length > 1) {
        const labels = audioConsumers.map((_, index) => `srca${inputIndex}_${index}`)
        filterParts.push(`[${inputIndex}:a]asplit=${labels.length}${labels.map((label) => `[${label}]`).join('')}`)
        audioConsumers.forEach((clip, index) => audioSourceByClip.set(clip.id, labels[index]))
      } else if (audioConsumers.length === 1) {
        audioSourceByClip.set(audioConsumers[0].id, `${inputIndex}:a`)
      }
    })
  }
  let gifPaletteInputLabel = ''
  if (gifFormat && gifPalettePass?.mode === 'use') {
    gifPaletteInputLabel = `${inputCount}:v`
    args.push('-i', gifPalettePass.palettePath)
    inputCount += 1
  }
  const subtitleInputIndex = inputCount
  if (subtitleFile?.mode === 'soft') args.push('-i', subtitleFile.filePath)
  const logicalCanvas = resolveCanvasSize(
    clips.filter((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo),
    projectSettings
  ) || { w: 1920, h: 1080 }
  const overlayOutputSize = outputSize ?? logicalCanvas
  const videoLabels: {
    label: string
    trackIndex: number
    startTime: number
    id: string
    overlayX: string
    overlayY: string
  }[] = []
  const audioLabels: string[] = []

  inputs.forEach((clip, index) => {
    const ops = operationsByClip[clip.id] || []
    const volume = ops.find((op) => op.type === 'volume' && op.enabled)
    const pitch = ops.find((op) => op.type === 'pitch' && op.enabled)
    const range = getClipTimelineRange(clip, operationsByClip)
    const { trimStart, trimEnd, speedRate } = range
    const phase = plan?.phases.get(clip.id)
    const visibleDuration = phase?.duration ?? range.visibleDuration
    const offset = phase?.offset ?? 0
    const inputSeekStart = inputSeekStartByClip.get(clip.id) ?? 0

    if (clip.track === 'video' && clip.mediaInfo.hasVideo && !audioOnlyFormat) {
      const transform = getTransformParams(ops)
      const timings = timeline.byClip.get(clip.id) ?? []
      const span = spans.get(clip.id)!
      const filterTrimStart = Math.max(0, span.trimStart - inputSeekStart)
      const filterTrimEnd = Math.max(filterTrimStart + 0.001, span.trimEnd - inputSeekStart)
      const vFilters = [
        `trim=start=${filterTrimStart}:end=${filterTrimEnd}`,
        ...videoTimeFilters(span)
      ]
      // Decimate after the speed PTS transform but before scaling, RGBA
      // conversion and compositing. A 16x clip otherwise makes those expensive
      // filters process roughly sixteen frames for every frame that survives.
      if (sequentialVideoFastPath || speedRate > 1.0001 || timings.length || isImagePath(clip.filePath)) {
        vFilters.push(`fps=${animatedFps}`)
      }
      const redaction = privacyFilter(ops, index)
      if (redaction) vFilters.push(redaction)
      const crop = cropFilter(ops, clip.mediaInfo)
      if (crop) vFilters.push(crop)
      if (directFrames) {
        vFilters.push('setsar=1', 'format=' + H264_FRAME_FORMAT[h264Encoder])
      } else if (outputSize) {
        vFilters.push(...(
          sequentialVideoFastPath
            ? buildSequenceScaleFilters(
                outputSize,
                sanitizeColor(getProjectSettings(projectSettings).canvas.backgroundColor)
              )
            : buildVideoScaleFilters(transform, outputSize)
        ))
      }
      // Fade parameters are relative to the original clip, not the range.
      const hasFade = ops.some(op => op.type === 'fade' && op.enabled)
      if (hasFade && offset > 0) vFilters.push(`setpts=PTS+${offset}/TB`)
      addVideoFadeFilters(vFilters, ops, visibleDuration, clip.startTime - span.start)
      if (hasFade && offset > 0) vFilters.push('setpts=PTS-STARTPTS')
      addVideoTransitionFilters(vFilters, clip, timings, span.start)
      if (!sequentialVideoFastPath) vFilters.push(`setpts=PTS+${span.start}/TB`)
      const sourceLabel = videoSourceByClip.get(clip.id)
      if (!sourceLabel) throw new Error(`视频片段缺少输入流：${clip.id}`)
      filterParts.push(`[${sourceLabel}]${vFilters.join(',')}[v${index}]`)
      const overlay = buildOverlayExpr(transform, clip, timings, overlayOutputSize, logicalCanvas)
      videoLabels.push({
        label: `v${index}`,
        trackIndex: clip.trackIndex,
        startTime: clip.startTime,
        id: clip.id,
        overlayX: overlay.x,
        overlayY: overlay.y
      })
    }

    if (!animatedImageFormat && effectiveAudioIds.has(clip.id)) {
      const aFilters: string[] = []
      const filterTrimStart = Math.max(0, trimStart - inputSeekStart)
      const filterTrimEnd = Math.max(filterTrimStart + 0.001, trimEnd - inputSeekStart)
      aFilters.push(`atrim=start=${filterTrimStart}:end=${filterTrimEnd}`)
      aFilters.push('asetpts=PTS-STARTPTS')
      aFilters.push(...buildAudioAdjustmentFilters({
        speedRate,
        volumePercent: volume ? (volume.params as VolumeParams).percent : undefined,
        pitchPercent: pitch ? (pitch.params as PitchParams).percent : undefined,
        sampleRate: clip.mediaInfo.sampleRate
      }))
      const fades = fadesByClip.get(clip.id) ?? []
      if (fades.length && offset > 0) aFilters.push(`asetpts=PTS+${offset}/TB`)
      for (const fade of fades) {
        const start = Math.max(0, Math.min(fade.startOffset + offset, visibleDuration))
        const length = Math.min(fade.endOffset + offset, visibleDuration) - start
        if (length > 0.01) aFilters.push(`afade=t=${fade.kind}:st=${start.toFixed(3)}:d=${length.toFixed(3)}`)
      }
      if (fades.length && offset > 0) aFilters.push('asetpts=PTS-STARTPTS')

      const delayMs = Math.max(0, Math.round(clip.startTime * 1000))
      // Use legacy-compatible list syntax instead of `all=1` for older FFmpeg builds.
      const adelayDelays = Array(16).fill(delayMs).join('|')
      aFilters.push(`adelay=${adelayDelays}`)
      const sourceLabel = audioSourceByClip.get(clip.id)
      if (!sourceLabel) throw new Error(`音频片段缺少输入流：${clip.id}`)
      filterParts.push(`[${sourceLabel}]${aFilters.join(',')}[a${index}]`)
      audioLabels.push(`a${index}`)
    }
  })

  let videoOutLabel = ''
  if (sequentialVideoFastPath && videoLabels.length > 0) {
    const sortedVideo = videoLabels.slice().sort((a, b) => a.startTime - b.startTime || a.id.localeCompare(b.id))
    if (sortedVideo.length === 1) {
      videoOutLabel = sortedVideo[0].label
    } else {
      videoOutLabel = 'vsequence'
      filterParts.push(
        `${sortedVideo.map((item) => `[${item.label}]`).join('')}concat=n=${sortedVideo.length}:v=1:a=0[${videoOutLabel}]`
      )
    }
  } else if (!audioOnlyFormat && outputSize) {
    const bg = sanitizeColor(getProjectSettings(projectSettings).canvas.backgroundColor)
    filterParts.push(`color=c=${bg}:s=${outputSize.w}x${outputSize.h}:r=${frameRate}:d=${workDuration}[base]`)
    const sortedVideo = videoLabels
      .slice()
      .sort(compareVideoOverlayOrder)
    const mattesByRightClip = new Map<string, Array<{
      transition: TimelineTransition
      transitionIndex: number
      start: number
      end: number
      boundary: number
    }>>()
    timeline.timings.forEach((timing, transitionIndex) => {
      const { transition } = timing
      if (transition.type !== 'fadeblack' && transition.type !== 'fadewhite') return
      const start = Math.max(0, timing.start)
      const end = Math.min(workDuration, timing.end)
      if (end - start <= 0.02) return
      const entry = {
        transition,
        transitionIndex,
        start,
        end,
        boundary: Math.max(start, Math.min(end, timing.boundary))
      }
      const entries = mattesByRightClip.get(transition.rightClipId)
      if (entries) entries.push(entry)
      else mattesByRightClip.set(transition.rightClipId, [entry])
    })
    let current = 'base'
    sortedVideo.forEach((item, idx) => {
      const next = `vout${idx}`
      filterParts.push(
        `[${current}][${item.label}]overlay=x='${item.overlayX}':y='${item.overlayY}':eof_action=pass[${next}]`
      )
      current = next
      for (const entry of mattesByRightClip.get(item.id) ?? []) {
        const duration = entry.end - entry.start
        const fadeInDuration = Math.max(0.01, entry.boundary - entry.start)
        const fadeOutDuration = Math.max(0.01, entry.end - entry.boundary)
        const matte = `matte${entry.transitionIndex}`
        const matteOut = `matteout${entry.transitionIndex}`
        const color = entry.transition.type === 'fadewhite' ? 'white' : 'black'
        filterParts.push(
          `color=c=${color}:s=${outputSize.w}x${outputSize.h}:r=${frameRate}:d=${duration},format=rgba,` +
          `fade=t=in:st=0:d=${fadeInDuration.toFixed(3)}:alpha=1,` +
          `fade=t=out:st=${fadeInDuration.toFixed(3)}:d=${fadeOutDuration.toFixed(3)}:alpha=1,` +
          `setpts=PTS+${entry.start.toFixed(3)}/TB[${matte}]`
        )
        filterParts.push(`[${current}][${matte}]overlay=eof_action=pass[${matteOut}]`)
        current = matteOut
      }
    })
    videoOutLabel = current
  }

  if (videoOutLabel && (outputOffset > 0 || workDuration > timelineDuration)) {
    filterParts.push(`[${videoOutLabel}]trim=start=${outputOffset}:duration=${timelineDuration},setpts=PTS-STARTPTS[window]`)
    videoOutLabel = 'window'
  }
  const burnPath = subtitleFile?.mode === 'burn_in' ? subtitleFile.filePath : subtitleFile?.titleFilePath
  if (burnPath && videoOutLabel) {
    filterParts.push(`[${videoOutLabel}]ass=filename='${escapeFfmpegFilterPath(burnPath)}'[subtitled]`)
    videoOutLabel = 'subtitled'
  }

  if (gifFormat && videoOutLabel) {
    const palette = getGifPaletteOptions(encoding)
    if (gifPalettePass?.mode === 'generate') {
      filterParts.push(
        `[${videoOutLabel}]fps=${animatedFps},palettegen=${palette.palettegen}[gifpalette]`
      )
      videoOutLabel = 'gifpalette'
    } else if (gifPalettePass?.mode === 'use') {
      filterParts.push(
        `[${videoOutLabel}]fps=${animatedFps}[gifvideo];` +
        `[gifvideo][${gifPaletteInputLabel}]paletteuse=${palette.paletteuse}[gifout]`
      )
      videoOutLabel = 'gifout'
    } else {
      filterParts.push(
        `[${videoOutLabel}]fps=${animatedFps},split[g0][g1];` +
        `[g0]palettegen=${palette.palettegen}[pal];[g1][pal]paletteuse=${palette.paletteuse}[gifout]`
      )
      videoOutLabel = 'gifout'
    }
  } else if (webpFormat && videoOutLabel) {
    filterParts.push(`[${videoOutLabel}]fps=${animatedFps}[webpout]`)
    videoOutLabel = 'webpout'
  } else if (videoOutLabel && !directFrames) {
    filterParts.push(`[${videoOutLabel}]fps=${frameRate},format=yuv420p[vfinal]`)
    videoOutLabel = 'vfinal'
  }

  let audioOutLabel = ''
  if (audioLabels.length) {
    const mix = audioLabels.length > 1
      ? `amix=inputs=${audioLabels.length}:normalize=0:dropout_transition=0,alimiter=limit=0.95,` : ''
    const window = timelineDuration > 0
      ? `apad=whole_dur=${workDuration},atrim=start=${outputOffset}:duration=${timelineDuration},` : ''
    const sources = audioLabels.map(label => `[${label}]`).join('')
    filterParts.push(`${sources}${mix}${window}asetpts=PTS-STARTPTS[aout]`)
    audioOutLabel = 'aout'
  }

  if (filterParts.length > 0) {
    args.push('-filter_complex', filterParts.join(';'))
  }

  if (videoOutLabel) {
    args.push('-map', `[${videoOutLabel}]`)
    if (gifFormat && gifPalettePass?.mode === 'generate') {
      args.push('-frames:v', '1', '-c:v', 'png', '-threads', '1', '-update', '1')
    } else if (animatedImageFormat) {
      args.push('-loop', gifLoop === 'once' ? (gifFormat ? '-1' : '1') : '0')
      if (webpFormat) {
        // Use libwebp for broader FFmpeg compatibility across bundled builds.
        args.push(
          '-c:v', 'libwebp',
          '-lossless', '0',
          '-quality', String(encoding.webpQuality),
          '-compression_level', String(encoding.webpCompressionLevel)
        )
      }
    } else if (format === 'webm') {
      args.push('-c:v', 'libvpx-vp9')
      args.push('-cpu-used', String(encoding.vp9CpuUsed))
      args.push(...getVp9ParallelArgs(outputSize?.w ?? overlayOutputSize.w))
      if (encoding.videoBitrateKbps) {
        args.push('-b:v', `${encoding.videoBitrateKbps}k`)
      } else {
        args.push('-b:v', '0', '-crf', String(encoding.vp9Crf))
      }
    } else {
      args.push(...getH264EncoderArgs(h264Encoder, encoding, directFrames))
    }
  } else {
    args.push('-vn')
  }

  if (animatedImageFormat) {
    args.push('-an')
  } else if (audioOutLabel) {
    args.push('-map', `[${audioOutLabel}]`)
    args.push(...getAudioCodecArgs(
      format,
      encoding,
      clips
        .filter((clip) => effectiveAudioIds.has(clip.id))
        .map((clip) => clip.mediaInfo.sampleRate)
    ))
  } else {
    args.push('-an')
  }

  if (subtitleFile?.mode === 'soft') {
    args.push('-map', `${subtitleInputIndex}:0`, '-c:s', subtitleFile.codec)
  }
  if (format === 'mp4' || format === 'mov') {
    args.push('-movflags', '+faststart')
  }
  args.push('-map_metadata', '-1')
  if (timelineDuration > 0) args.push('-t', timelineDuration.toFixed(3))
  args.push(outputPath)
  return args
}

export function isAudioFormat(format: ExportOptions['format']): boolean {
  return ['mp3', 'wav', 'flac', 'aac', 'opus'].includes(format)
}
