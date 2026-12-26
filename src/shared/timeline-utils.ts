// ============================================================
// Timeline utils — shared time model helpers
// ============================================================

import type { MediaOperation, SpeedParams, TrimParams, TimelineClip, SubtitleCue } from './types'

export interface ClipTimelineRange {
  trimStart: number
  trimEnd: number
  speedRate: number
  visibleDuration: number
  start: number
  end: number
}

export function getClipOperations(clipId: string, operationsByClip?: Record<string, MediaOperation[]>): MediaOperation[] {
  const operations = operationsByClip?.[clipId]
  return Array.isArray(operations) ? operations : []
}

export function getTrimParams(
  duration: number,
  operations?: MediaOperation[]
): { trimStart: number; trimEnd: number } {
  const trimOp = operations?.find((op) => op.type === 'trim' && op.enabled)
  if (!trimOp) {
    return { trimStart: 0, trimEnd: duration }
  }
  const params = trimOp.params as TrimParams
  const trimStart = Math.max(0, Math.min(params.startTime, duration))
  const trimEnd = Math.max(trimStart, Math.min(params.endTime, duration))
  return { trimStart, trimEnd }
}

export function getSpeedRate(operations?: MediaOperation[]): number {
  const speedOp = operations?.find((op) => op.type === 'speed' && op.enabled)
  const rate = speedOp ? (speedOp.params as SpeedParams).rate : 1.0
  return rate > 0 ? rate : 1.0
}

export function getVisibleDurationFromOps(
  duration: number,
  operations?: MediaOperation[]
): number {
  const { trimStart, trimEnd } = getTrimParams(duration, operations)
  const speedRate = getSpeedRate(operations)
  const trimmed = Math.max(0, trimEnd - trimStart)
  return trimmed / speedRate
}

export function getClipVisibleDuration(
  clip: TimelineClip,
  operationsByClip?: Record<string, MediaOperation[]>
): number {
  return getClipTimelineRange(clip, operationsByClip).visibleDuration
}

export function getClipTimelineRange(
  clip: TimelineClip,
  operationsByClip?: Record<string, MediaOperation[]>
): ClipTimelineRange {
  const ops = getClipOperations(clip.id, operationsByClip)
  const { trimStart: rawTrimStart, trimEnd: rawTrimEnd } = getTrimParams(clip.duration, ops)
  const boundStart = Math.max(0, Math.min(clip.trimBoundStart ?? 0, clip.duration))
  const boundEnd = Math.max(boundStart, Math.min(clip.trimBoundEnd ?? clip.duration, clip.duration))
  const trimStart = Math.max(boundStart, Math.min(rawTrimStart, boundEnd))
  const trimEnd = Math.max(trimStart, Math.min(rawTrimEnd, boundEnd))
  const speedRate = getSpeedRate(ops)
  const visibleDuration = Math.max(0, trimEnd - trimStart) / speedRate
  const start = clip.startTime
  const end = start + visibleDuration
  return { trimStart, trimEnd, speedRate, visibleDuration, start, end }
}

export function timelineTimeToMediaTime(
  clip: TimelineClip,
  operationsByClip: Record<string, MediaOperation[]>,
  timelineTime: number
): number {
  const range = getClipTimelineRange(clip, operationsByClip)
  const local = range.trimStart + (timelineTime - range.start) * range.speedRate
  return Math.min(range.trimEnd, Math.max(range.trimStart, local))
}

export function mediaTimeToTimelineTime(
  clip: TimelineClip,
  operationsByClip: Record<string, MediaOperation[]>,
  mediaTime: number
): number {
  const range = getClipTimelineRange(clip, operationsByClip)
  const clampedMedia = Math.min(range.trimEnd, Math.max(range.trimStart, mediaTime))
  return range.start + (clampedMedia - range.trimStart) / range.speedRate
}

export function getTimelineDuration(
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>,
  subtitles?: readonly SubtitleCue[]
): number {
  const mediaEnd = clips.reduce((max, clip) => {
    const duration = getClipVisibleDuration(clip, operationsByClip)
    return Math.max(max, clip.startTime + duration)
  }, 0)
  return subtitles?.reduce((end, cue) => Math.max(end, cue.endTime), mediaEnd) ?? mediaEnd
}

type VideoOverlayCandidate = Pick<TimelineClip, 'id' | 'trackIndex' | 'startTime'>

/**
 * Export overlays video clips in this order. Later items render above earlier ones.
 */
export function compareVideoOverlayOrder(
  a: VideoOverlayCandidate,
  b: VideoOverlayCandidate
): number {
  if (a.trackIndex !== b.trackIndex) return a.trackIndex - b.trackIndex
  if (a.startTime !== b.startTime) return a.startTime - b.startTime
  return a.id.localeCompare(b.id)
}

/**
 * The preview should pick the same clip that export would render last/topmost.
 */
export function getTopmostVideoClipAtTime<T extends TimelineClip>(
  clips: T[],
  operationsByClip: Record<string, MediaOperation[]>,
  timelineTime: number
): T | null {
  let top: T | null = null
  for (const clip of clips) {
    if (clip.track !== 'video' || !clip.mediaInfo.hasVideo) continue
    const range = getClipTimelineRange(clip, operationsByClip)
    if (timelineTime >= range.start && timelineTime < range.end &&
        (!top || compareVideoOverlayOrder(clip, top) > 0)) top = clip
  }
  return top
}
