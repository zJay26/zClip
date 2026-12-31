import { cropFits } from './crop'
import type {
  CropParams,
  AudioFadeSegment,
  MediaInfo,
  MediaOperation,
  OperationType,
  ProjectData,
  ProjectSettings,
  SubtitleCue,
  SubtitleStyle,
  SubtitleWord,
  TimelineClip,
  TimelineTransition
} from './types'
import { isSupportedMediaExtension, isImagePath } from './media-formats'
import { DEFAULT_SUBTITLE_STYLE, sortSubtitles } from './subtitle-utils'
import { getClipTimelineRange, getTimelineDuration } from './timeline-utils'
import { normalizeTimelineTransitions } from './transition-utils'

const TRACK_TYPES = new Set(['video', 'audio'])
const TRANSITION_TYPES = new Set([
  'crossfade', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'slideleft', 'slideright'
])

type NumberRange = readonly [number, number]
const SOURCE_TIME_RANGE: NumberRange = [0, 365 * 86400]
const OPERATION_RANGES = {
  trim: { startTime: SOURCE_TIME_RANGE, endTime: SOURCE_TIME_RANGE },
  speed: { rate: [0.1, 16] },
  volume: { percent: [0, 1000] },
  pitch: { percent: [25, 400] },
  crop: { x: [0, 32767], y: [0, 32767], width: [1, 32768], height: [1, 32768] },
  privacy: { x: [0, 99], y: [0, 99], width: [1, 100], height: [1, 100], strength: [1, 100] },
  fade: { fadeIn: [0, 3600], fadeOut: [0, 3600] },
  transform: { scale: [0.1, 4], x: [-2000, 2000], y: [-2000, 2000], opacity: [0, 100] }
} as const satisfies Record<OperationType, Record<string, NumberRange>>

/** Bound continuous controls. Invalid types and discrete values still go through isMediaOperation. */
export function clampOperationPatch(
  type: OperationType, patch: Record<string, unknown>, trimBounds: { min: number; max: number }
): Record<string, unknown> {
  const result = { ...patch }
  for (const [key, range] of Object.entries<NumberRange>(OPERATION_RANGES[type])) {
    const value = patch[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    const [min, max] = type === 'trim' ? [trimBounds.min, trimBounds.max] : range
    result[key] = Math.min(max, Math.max(min, value))
  }
  return result
}

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function finite(value: unknown, min = -Number.MAX_VALUE, max = Number.MAX_VALUE): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value)
}

function optionalString(value: unknown, maxLength: number): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= maxLength)
}

export function isMediaInfo(value: unknown): value is MediaInfo {
  if (!object(value)) return false
  const hasVideo = value.hasVideo === true
  const hasAudio = value.hasAudio === true
  return (
    finite(value.duration, 0.001, 60 * 60 * 24 * 365) &&
    finite(value.width, 0, 32_768) &&
    finite(value.height, 0, 32_768) &&
    finite(value.fps, 0, 1000) &&
    finite(value.sampleRate, 0, 1_000_000) &&
    Number.isSafeInteger(value.fileSize) && finite(value.fileSize, 0, Number.MAX_SAFE_INTEGER) &&
    typeof value.filePath === 'string' && value.filePath.length > 0 && value.filePath.length <= 32_768 && !value.filePath.includes('\0') &&
    typeof value.videoCodec === 'string' && value.videoCodec.length <= 128 &&
    typeof value.audioCodec === 'string' && value.audioCodec.length <= 128 &&
    typeof value.hasVideo === 'boolean' && typeof value.hasAudio === 'boolean' &&
    (hasVideo || hasAudio) &&
    (value.isImage === undefined || value.isImage === false || (value.isImage === true && hasVideo && !hasAudio)) &&
    (!hasVideo || (value.width > 0 && value.height > 0 && value.fps > 0 && value.videoCodec.length > 0)) &&
    (!hasAudio || (value.sampleRate > 0 && value.audioCodec.length > 0)) &&
    optionalString(value.containerFormat, 256) && optionalString(value.pixelFormat, 128) &&
    (value.rotation === undefined || typeof value.rotation === 'number' && [0, 90, 180, 270].includes(value.rotation)) &&
    (value.isVariableFrameRate === undefined || typeof value.isVariableFrameRate === 'boolean') &&
    (value.sampleAspectRatio === undefined || (typeof value.sampleAspectRatio === 'string' && value.sampleAspectRatio.length <= 64)) &&
    (value.colorSpace === undefined || (typeof value.colorSpace === 'string' && value.colorSpace.length <= 128)) &&
    (value.playbackPath === undefined || (typeof value.playbackPath === 'string' && value.playbackPath.length > 0 && value.playbackPath.length <= 32_768 && !value.playbackPath.includes('\0'))) &&
    (value.playbackIsProxy === undefined || typeof value.playbackIsProxy === 'boolean') &&
    (value.playbackProxyFailed === undefined || typeof value.playbackProxyFailed === 'boolean')
  )
}

export function isMediaOperation(value: unknown): value is MediaOperation {
  if (!object(value) || !validId(value.id) || typeof value.type !== 'string' ||
      !Object.prototype.hasOwnProperty.call(OPERATION_RANGES, value.type)) return false
  if (typeof value.enabled !== 'boolean' || !object(value.params)) return false
  const params = value.params
  const ranges = OPERATION_RANGES[value.type as OperationType]
  if (!Object.entries<NumberRange>(ranges).every(([key, [min, max]]) => finite(params[key], min, max))) return false
  switch (value.type) {
    case 'crop': return cropFits(params as unknown as CropParams, { width: 32768, height: 32768 })
    case 'privacy':
      return (params.mode === 'mosaic' || params.mode === 'blur') &&
        Number(params.x) + Number(params.width) <= 100 && Number(params.y) + Number(params.height) <= 100
    case 'trim': return (params.endTime as number) >= (params.startTime as number)
    case 'speed': case 'volume': case 'pitch': case 'fade': return true
    case 'transform':
      return (
        typeof params.fit === 'string' && ['contain', 'cover', 'stretch'].includes(params.fit) &&
        typeof params.rotation === 'number' && [0, 90, 180, 270].includes(params.rotation) &&
        typeof params.flipX === 'boolean' && typeof params.flipY === 'boolean'
      )
    default: return false
  }
}

export function isTimelineClip(value: unknown): value is TimelineClip {
  if (!object(value)) return false
  if (!validId(value.id) || !validId(value.groupId) ||
      typeof value.filePath !== 'string' || value.filePath.length === 0 || value.filePath.length > 32_768 || value.filePath.includes('\0') ||
      !isSupportedMediaExtension(value.filePath) ||
      !finite(value.startTime, 0, 60 * 60 * 24 * 365) || !finite(value.duration, 0.001, 60 * 60 * 24 * 365) ||
      typeof value.track !== 'string' || !TRACK_TYPES.has(value.track) || !finite(value.trackIndex, 0, 64) || !Number.isInteger(value.trackIndex) ||
      (value.embeddedAudioEnabled !== undefined && typeof value.embeddedAudioEnabled !== 'boolean') ||
      !isMediaInfo(value.mediaInfo) || value.mediaInfo.filePath !== value.filePath ||
      isImagePath(value.filePath) !== !!value.mediaInfo.isImage) return false
  const trimBoundStart = value.trimBoundStart ?? 0
  const trimBoundEnd = value.trimBoundEnd ?? value.duration
  return finite(trimBoundStart, 0, value.duration) && finite(trimBoundEnd, trimBoundStart, value.duration) &&
    (value.track === 'video' ? value.mediaInfo.hasVideo : value.mediaInfo.hasAudio)
}

export function isTimelineTransition(value: unknown): value is TimelineTransition {
  return object(value) && validId(value.id) && typeof value.type === 'string' && TRANSITION_TYPES.has(value.type) &&
    validId(value.leftClipId) && validId(value.rightClipId) && value.leftClipId !== value.rightClipId &&
    finite(value.startOffset, -3600, -0.001) && finite(value.endOffset, 0.001, 3600) &&
    value.endOffset > value.startOffset
}

export function isAudioFadeSegment(value: unknown): value is AudioFadeSegment {
  return object(value) && validId(value.id) && validId(value.clipId) &&
    (value.kind === 'in' || value.kind === 'out') && finite(value.startOffset, 0, 10 * 365 * 86400) &&
    finite(value.endOffset, value.startOffset as number, 10 * 365 * 86400) && value.endOffset > value.startOffset
}

export const MAX_SUBTITLE_CUES = 20_000
export const MAX_SUBTITLE_WORDS = 2_000

function validTimedText(value: Record<string, unknown>): value is Record<string, unknown> & Pick<SubtitleCue, 'text' | 'startTime' | 'endTime'> {
  return finite(value.startTime, 0) && finite(value.endTime, 0) && value.endTime > value.startTime &&
    typeof value.text === 'string' && value.text.length <= 2000 && Boolean(value.text.trim()) && !value.text.includes('\0')
}

export function isSubtitleWord(value: unknown): value is SubtitleWord {
  return object(value) && validTimedText(value) &&
    (value.confidence === undefined || finite(value.confidence, 0, 1))
}

export function isSubtitleCue(value: unknown): value is SubtitleCue {
  if (!object(value) || !validId(value.id) || !validTimedText(value) ||
      !optionalString(value.speaker, 256) || (value.clipId !== undefined && !validId(value.clipId))) return false
  const { startTime, endTime } = value
  if (value.title !== undefined) {
    const title = value.title
    const color = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
    if (!object(title) || !finite(title.x, 0, 100) || !finite(title.y, 0, 100) ||
      !finite(title.fontSize, 12, 300) || !color(title.fontColor) || !color(title.backgroundColor) ||
      !finite(title.backgroundOpacity, 0, 100) || typeof title.bold !== 'boolean') return false
  }
  if (value.words === undefined) return true
  if (!Array.isArray(value.words) || value.words.length > MAX_SUBTITLE_WORDS) return false
  for (const word of value.words) {
    if (!isSubtitleWord(word) || word.startTime < startTime || word.endTime > endTime) return false
  }
  return true
}

export function isSubtitleCueList(value: unknown): value is SubtitleCue[] {
  if (!Array.isArray(value) || value.length > MAX_SUBTITLE_CUES) return false
  const ids = new Set<string>()
  for (const cue of value) {
    if (!isSubtitleCue(cue) || ids.has(cue.id)) return false
    ids.add(cue.id)
  }
  return true
}

export function isSubtitleStyle(value: unknown): value is SubtitleStyle {
  if (!object(value)) return false
  const color = (v: unknown) => typeof v === 'string' && /^#[\da-f]{6}$/i.test(v)
  return typeof value.fontFamily === 'string' && Boolean(value.fontFamily.trim()) && value.fontFamily.length <= 256 &&
    !/[,\x00-\x1f\x7f]/.test(value.fontFamily) && finite(value.fontSize, 12, 160) && color(value.fontColor) &&
    color(value.backgroundColor) && finite(value.backgroundOpacity, 0, 100) && color(value.outlineColor) &&
    finite(value.outlineWidth, 0, 12) && (value.position === 'bottom' || value.position === 'center' || value.position === 'top') &&
    finite(value.marginV, 0, 400)
}

export function isProjectData(value: unknown): value is ProjectData {
  if (!object(value) || (value.schemaVersion !== 1 && value.schemaVersion !== 2) || !Array.isArray(value.clips)) return false
  if (!optionalString(value.createdWith, 128) || (value.minReaderVersion !== undefined &&
    value.minReaderVersion !== 1 && value.minReaderVersion !== 2)) return false
  if ((value.subtitles !== undefined && !isSubtitleCueList(value.subtitles)) ||
      (value.subtitleStyle !== undefined && !isSubtitleStyle(value.subtitleStyle))) return false
  if (typeof value.savedAt !== 'string' || value.savedAt.length === 0 || value.savedAt.length > 64 || !Number.isFinite(Date.parse(value.savedAt))) return false
  if (value.clips.length > 10_000 || !value.clips.every(isTimelineClip)) return false
  if (!object(value.operationsByClip) || !object(value.linkedGroups)) return false
  const clipIds = new Set(value.clips.map((item) => item.id))
  // Older single-lane files have no style metadata or overlapping text layers.
  if (value.schemaVersion === 1 && !value.subtitleStyle && Array.isArray(value.subtitles)) {
    const legacy = value.subtitles as SubtitleCue[]
    if (legacy.length > 2000 || legacy.some((cue,i) =>
      cue.text.length > 500 || (i > 0 && cue.startTime < legacy[i - 1].endTime))) return false
  }
  if (value.boundSubtitleSources !== undefined && (!isSubtitleCueList(value.boundSubtitleSources) ||
    value.boundSubtitleSources.some(c => !c.clipId || !clipIds.has(c.clipId)))) return false
  if (clipIds.size !== value.clips.length) return false
  const clipsById = new Map(value.clips.map((item) => [item.id, item]))
  const operationIds = new Set<string>()
  const operationEntries = Object.entries(value.operationsByClip)
  if (operationEntries.length > value.clips.length) return false
  for (const [clipId, operations] of operationEntries) {
    if (!clipIds.has(clipId) || !Array.isArray(operations) || operations.length > 100 || !operations.every(isMediaOperation)) return false
    const operationTypes = new Set<string>()
    for (const operation of operations) {
      if (operationIds.has(operation.id) || operationTypes.has(operation.type)) return false
      operationIds.add(operation.id)
      operationTypes.add(operation.type)
    }
    const clip = clipsById.get(clipId)
    const crop = operations.find(item => item.type === 'crop')
    if (crop && (clip?.track !== 'video' || !cropFits(crop.params as CropParams, clip.mediaInfo))) return false
    const trim = operations.find((item) => item.type === 'trim')
    if (clip && trim) {
      const params = trim.params as { startTime: number; endTime: number }
      const min = clip.trimBoundStart ?? 0
      const max = clip.trimBoundEnd ?? clip.duration
      if (params.startTime < min || params.endTime > max) return false
    }
  }
  const linkedGroupEntries = Object.entries(value.linkedGroups)
  if (linkedGroupEntries.length > 20_000 || linkedGroupEntries.some(([groupId, linked]) =>
    !validId(groupId) || typeof linked !== 'boolean'
  )) return false
  const transitions = value.transitions ?? []
  const fades = value.audioFades ?? []
  if (!Array.isArray(transitions) || transitions.length > 10_000 || !transitions.every(isTimelineTransition)) return false
  if (!Array.isArray(fades) || fades.length > 20_000 || !fades.every(isAudioFadeSegment)) return false
  if (transitions.some((item) => !clipIds.has(item.leftClipId) || !clipIds.has(item.rightClipId))) return false
  if (fades.some((item) => !clipIds.has(item.clipId))) return false
  const transitionIds = new Set<string>()
  const transitionPairs = new Set<string>()
  for (const transition of transitions) {
    const left = clipsById.get(transition.leftClipId)
    const right = clipsById.get(transition.rightClipId)
    const pair = `${transition.leftClipId}\0${transition.rightClipId}`
    if (!left || !right || left.track !== 'video' || right.track !== 'video' ||
        left.trackIndex !== right.trackIndex || left.startTime > right.startTime ||
        transitionIds.has(transition.id) || transitionPairs.has(pair)) return false
    transitionIds.add(transition.id)
    transitionPairs.add(pair)
  }
  const fadeIds = new Set<string>()
  const fadeTargets = new Set<string>()
  for (const fade of fades) {
    const clip = clipsById.get(fade.clipId)
    const target = `${fade.clipId}\0${fade.kind}`
    if (!clip?.mediaInfo.hasAudio || fadeIds.has(fade.id) || fadeTargets.has(target)) return false
    const visibleDuration = getClipTimelineRange(clip, value.operationsByClip as Record<string, MediaOperation[]>).visibleDuration
    if (fade.endOffset > visibleDuration) return false
    fadeIds.add(fade.id)
    fadeTargets.add(target)
  }
  if (!finite(value.videoTrackCount, 1, 16) || !Number.isInteger(value.videoTrackCount) ||
      !finite(value.audioTrackCount, 1, 16) || !Number.isInteger(value.audioTrackCount)) return false
  if (value.clips.some((clip) => clip.trackIndex >= (clip.track === 'video' ? value.videoTrackCount as number : value.audioTrackCount as number))) return false
  const mediaDuration = getTimelineDuration(value.clips, value.operationsByClip as Record<string, MediaOperation[]>)
  const timelineDuration = (value.subtitles as SubtitleCue[] | undefined)?.reduce((end, cue) =>
    Math.max(end, cue.endTime), mediaDuration) ?? mediaDuration
  return finite(value.currentTime, 0, Math.max(0, timelineDuration) + 0.001) && isProjectSettings(value.projectSettings)
}

export function isProjectSettings(value: unknown): value is ProjectSettings {
  if (!object(value) || !object(value.canvas)) return false
  const canvas = value.canvas
  return typeof canvas.preset === 'string' && ['source', 'landscape', 'portrait', 'square', 'social', 'custom'].includes(canvas.preset) &&
    finite(canvas.width, 16, 16_384) && Number.isInteger(canvas.width) &&
    finite(canvas.height, 16, 16_384) && Number.isInteger(canvas.height) &&
    typeof canvas.backgroundColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(canvas.backgroundColor) &&
    (value.frameRate === undefined || finite(value.frameRate, 1, 240))
}

export function sanitizeProjectForPersistence(data: ProjectData): ProjectData {
  const clips = data.clips.map((item) => ({
    ...item,
    mediaInfo: {
      ...item.mediaInfo,
      filePath: item.filePath,
      playbackPath: undefined,
      playbackIsProxy: false,
      playbackProxyFailed: false
    }
  }))
  return {
    ...data,
    clips,
    subtitles: sortSubtitles(data.subtitles ?? []),
    subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE, ...data.subtitleStyle },
    transitions: normalizeTimelineTransitions(data.transitions, clips, data.operationsByClip)
  }
}
