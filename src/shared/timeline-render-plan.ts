import type {
  AudioFadeSegment, ExportRange, MediaOperation, SubtitleCue, TimelineClip, TimelineTransition
} from './types'
import type { TimelineIndex } from './timeline-index'
import { getTimelineIndex } from './timeline-index'
import { getClipTimelineRange, getTimelineDuration } from './timeline-utils'
import { transitionTimelineTimeToMediaTime } from './transition-utils'
import { getEffectiveTimelineAudioClips } from './audio-utils'

type Operations = Record<string, MediaOperation[]>
type ClipPhase = { offset: number; duration: number }

export interface TimelineRenderPlan {
  clips: TimelineClip[]
  operationsByClip: Operations
  transitions: TimelineTransition[]
  audioFades: AudioFadeSegment[]
  phases: Map<string, ClipPhase>
  /** Requested output in project time. */
  startTime: number
  duration: number
  /** Working span includes any cross-boundary effects, discarded after mixing. */
  workDuration: number
  outputOffset: number
}

/** Preserve complete interpolation intervals even when only the incoming or
 * outgoing side intersects the output. Other sources still seek straight to
 * the selected range, including hours-long clips with short range exports. */
export function sliceTimelineForRange(
  clips: TimelineClip[],
  operationsByClip: Operations,
  range?: ExportRange,
  transitions: TimelineTransition[] = [],
  audioFades: AudioFadeSegment[] = [],
  subtitles: SubtitleCue[] = []
): TimelineRenderPlan {
  const total = getTimelineDuration(clips, operationsByClip, subtitles)
  const phases = new Map<string, ClipPhase>()
  if (!range) {
    return { clips, operationsByClip, transitions, audioFades, phases,
      startTime: 0, duration: total, workDuration: total, outputOffset: 0 }
  }

  const startTime = Math.max(0, Math.min(range.startTime, total))
  const endTime = Math.max(startTime, Math.min(range.endTime, total))
  let from = startTime
  let to = endTime
  const activeEffects: TimelineTransition[] = []
  for (const timing of getTimelineIndex(clips, operationsByClip, transitions).timings) {
    if (timing.end <= startTime || timing.start >= endTime) continue
    from = Math.min(from, timing.start)
    to = Math.max(to, timing.end)
    activeEffects.push(timing.transition)
  }

  const selected: TimelineClip[] = []
  const ops: Operations = Object.create(null)
  const audio = new Set(getEffectiveTimelineAudioClips(clips).map(clip => clip.id))
  for (const clip of clips) {
    const original = getClipTimelineRange(clip, operationsByClip)
    const start = Math.max(from, original.start)
    const end = Math.min(to, original.end)
    if (end <= start + 0.000001) continue
    const offset = start - original.start
    const params = {
      startTime: original.trimStart + offset * original.speedRate,
      endTime: original.trimStart + (end - original.start) * original.speedRate
    }
    const items = operationsByClip[clip.id] || []
    ops[clip.id] = items.some(op => op.type === 'trim')
      ? items.map(op => op.type === 'trim' ? { ...op, enabled: true, params } : op)
      : [{ id: 'trim-' + clip.id, type: 'trim', enabled: true, params }, ...items]
    phases.set(clip.id, { offset, duration: original.visibleDuration })
    // Keep hard bounds intact for real media handles. A linked audio track
    // outside this range must not reactivate the video's embedded audio.
    selected.push({ ...clip, startTime: start - from,
      ...(clip.track === 'video' && !audio.has(clip.id) && { embeddedAudioEnabled: false }) })
  }

  return {
    clips: selected, operationsByClip: ops, transitions: activeEffects, phases,
    // Keep negative starts and out-of-window ends. Clamping here restarts a
    // partially heard fade at zero volume instead of its original amplitude.
    audioFades: audioFades.flatMap(fade => {
      const phase = phases.get(fade.clipId)
      return phase ? [{ ...fade, startOffset: fade.startOffset - phase.offset,
        endOffset: fade.endOffset - phase.offset }] : []
    }),
    startTime, duration: endTime - startTime, outputOffset: startTime - from, workDuration: to - from
  }
}

export interface VideoSpan {
  start: number
  trimStart: number
  trimEnd: number
  speedRate: number
  head?: { source: number; timeline: number }
  tail?: { source: number; timeline: number }
}

/** Map incoming, ordinary and outgoing source spans with the same endpoints
 * used by the two HTML video decoders, including clips with partial handles. */
export function videoSpan(clip: TimelineClip, operations: Operations, index: TimelineIndex): VideoSpan {
  const range = getClipTimelineRange(clip, operations)
  const span: VideoSpan = { start: range.start, trimStart: range.trimStart, trimEnd: range.trimEnd,
    speedRate: range.speedRate }
  for (const timing of index.byClip.get(clip.id) ?? []) {
    const incoming = timing.right.id === clip.id
    const side = incoming ? 'right' : 'left'
    const start = transitionTimelineTimeToMediaTime(timing, side, timing.start)
    const end = transitionTimelineTimeToMediaTime(timing, side, timing.end)
    const segment = { source: end - start, timeline: timing.duration }
    if (incoming && (!span.head || timing.duration > span.head.timeline)) {
      span.start = timing.start
      span.trimStart = start
      span.head = segment
    } else if (!incoming && (!span.tail || timing.duration > span.tail.timeline)) {
      span.trimEnd = end
      span.tail = segment
    }
  }
  return span
}
