import type { MediaOperation, TimelineClip, TimelineTransition } from './types'
import { getClipTimelineRange, compareVideoOverlayOrder } from './timeline-utils'
import { getTimelineTransitionTiming, getTransitionCutIndex } from './transition-utils'
import type { TimelineTransitionTiming, TransitionCut } from './transition-utils'

type Operations = Record<string, MediaOperation[]>

function firstIndex(length: number, matches: (index: number) => boolean): number {
  let lo = 0
  let hi = length
  while (lo < hi) {
    const mid = (hi + lo) >>> 1
    if (matches(mid)) hi = mid
    else lo = mid + 1
  }
  return lo
}

// A long underlying video can span thousands of edits on the track above it.
// Index tracks separately so the long clip never defeats the binary search.
function intervals<T extends { start: number; end: number }>(entries: T[]) {
  entries.sort((a, b) => a.start - b.start)
  let end = -Infinity
  const ends = entries.map(entry => (end = Math.max(end, entry.end)))
  function at(time: number): T[] {
    const active: T[] = []
    const i = firstIndex(ends.length, index => ends[index] > time)
    for (let j = i; j < entries.length && entries[j].start <= time; j++) {
      if (entries[j].end > time) active.push(entries[j])
    }
    return active
  }
  function next(time: number): T | null {
    return entries[firstIndex(ends.length, index => ends[index] > time)] ?? null
  }
  return { at, next }
}

function buildTimelineIndex(clips: TimelineClip[], operations: Operations, transitions: TimelineTransition[]) {
  const clipById = new Map<string, TimelineClip>()
  const bands = new Map<string, Array<{ clip: TimelineClip; start: number; end: number }>>()
  const events: Array<{ clip: TimelineClip; start: number }> = []
  for (const clip of clips) {
    clipById.set(clip.id, clip)
    const { start, end } = getClipTimelineRange(clip, operations)
    if (end <= start) continue
    const key = clip.track + ':' + clip.trackIndex
    let entries = bands.get(key)
    if (!entries) bands.set(key, entries = [])
    const entry = { clip, start, end }
    entries.push(entry)
    events.push(entry)
  }
  events.sort((a, b) => a.start - b.start)
  const tracks = [...bands.values()].map(intervals)
  const clipsAt = (time: number) => tracks.flatMap(track => track.at(time).map(entry => entry.clip))
  const videosAt = (time: number) => clipsAt(time)
    .filter(clip => clip.track === 'video' && clip.mediaInfo.hasVideo)
    .sort(compareVideoOverlayOrder)
  function activeClip(time: number) {
    const active = clipsAt(time)
    let top: TimelineClip | null = null
    for (const clip of active) {
      if (clip.track === 'video' && clip.mediaInfo.hasVideo &&
        (!top || compareVideoOverlayOrder(top, clip) < 0)) top = clip
    }
    return top ?? active[0] ?? null
  }
  function nextClip(time: number) {
    const entry = events[firstIndex(events.length, index => events[index].start >= time - 0.0005)]
    return entry ? activeClip(entry.start) : null
  }

  const timings: TimelineTransitionTiming[] = []
  const byClip = new Map<string, TimelineTransitionTiming[]>()
  const byId = new Map<string, TimelineTransitionTiming>()
  const withEffect = new Set<string>()
  for (const transition of transitions) {
    const timing = getTimelineTransitionTiming(transition, clips, operations)
    if (!timing) continue
    timings.push(timing)
    byId.set(transition.id, timing)
    withEffect.add(transition.leftClipId)
    for (const id of [transition.leftClipId, transition.rightClipId]) {
      const group = byClip.get(id)
      if (group) group.push(timing)
      else byClip.set(id, [timing])
    }
  }
  const effects = intervals(timings)
  function activeTransition(time: number) {
    let top: TimelineTransitionTiming | null = null
    for (const effect of effects.at(time)) {
      if (!top || effect.trackIndex > top.trackIndex ||
        (effect.trackIndex === top.trackIndex && effect.start > top.start)) top = effect
    }
    return top
  }
  function preparedTransition(time: number, lead = 1.25) {
    const next = effects.next(time)
    return next && next.start <= time + lead ? next : null
  }
  const ordinaryCuts = getTransitionCutIndex(clips, operations).cuts.filter(cut => !withEffect.has(cut.left.id))
  function upcomingCut(time: number, lead = 1.25): TransitionCut | null {
    const eps = 0.0005
    let i = firstIndex(ordinaryCuts.length, index => ordinaryCuts[index].boundary >= time - eps)
    for (; i < ordinaryCuts.length; i++) {
      const cut = ordinaryCuts[i]
      if (cut.boundary > time + lead) break
      if (time < cut.leftRange.start - eps) continue
      // Don't steal a decoder for a cut hidden under another video.
      const before = Math.max(cut.leftRange.start, Math.min(time, cut.boundary - eps))
      if (activeClip(before)?.id === cut.left.id && activeClip(cut.boundary + eps)?.id === cut.right.id) return cut
    }
    return null
  }
  return {
    timings, byClip, byId, clipById, clipsAt, activeClip, nextClip, videosAt, activeTransition,
    nextTransition: effects.next, preparedTransition, upcomingCut
  }
}

export type TimelineIndex = ReturnType<typeof buildTimelineIndex>
const latest = new WeakMap<TimelineClip[], {
  operations: Operations; transitions: TimelineTransition[]; index: TimelineIndex
}>()

/** The React preview, playback loop and FFmpeg compiler consume immutable snapshots. */
export function getTimelineIndex(clips: TimelineClip[], operations: Operations, transitions: TimelineTransition[]) {
  const current = latest.get(clips)
  if (current?.operations === operations && current.transitions === transitions) return current.index
  const index = buildTimelineIndex(clips, operations, transitions)
  latest.set(clips, { operations, transitions, index })
  return index
}
