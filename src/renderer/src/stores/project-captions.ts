import type { MediaOperation, SubtitleCue, TimelineClip } from '../../../shared/types'
import { getClipTimelineRange, type ClipTimelineRange } from '../../../shared/timeline-utils'
import { sortSubtitles } from '../../../shared/subtitle-utils'
import { textForWordRange } from '../../../shared/transcript-timing'
import type { ProjectStore } from './project-store-types'
import { uid } from '../lib/utils'

type Timeline = { clips: TimelineClip[]; operationsByClip: Record<string, MediaOperation[]> }
type Bindings = Pick<ProjectStore, 'boundSubtitleSources' | 'subtitles'>

function ranges(timeline: Timeline) {
  return new Map(timeline.clips.map(c => [c.id, getClipTimelineRange(c, timeline.operationsByClip)]))
}

export function canBindCue(cue: SubtitleCue, timeline: Timeline) {
  if (!cue.clipId) return true
  const clip = timeline.clips.find(c => c.id === cue.clipId)
  if (!clip || cue.title) return false
  const { start, end } = getClipTimelineRange(clip, timeline.operationsByClip)
  return cue.startTime >= start - 1e-7 && cue.endTime <= end + 1e-7
}

function toSource(cue: SubtitleCue, range: ClipTimelineRange): SubtitleCue {
  const map = (time: number) => Math.max(0, range.trimStart + (time - range.start) * range.speedRate)
  const startTime = map(cue.startTime)
  const endTime = map(cue.endTime)
  return { ...cue, startTime, endTime,
    ...(cue.words && { words: cue.words.map(w => ({ ...w, startTime: map(w.startTime), endTime: map(w.endTime) })) }) }
}

/** Convert a binding back to its public, visible timeline interval. Never use
 * the last projected cue as a source for the next speed change or trim. */
function visibleCue(cue: SubtitleCue, range: ClipTimelineRange): SubtitleCue | null {
  const start = Math.max(cue.startTime, range.trimStart)
  const end = Math.min(cue.endTime, range.trimEnd)
  if (end - start < 1e-8) return null
  const project = (time: number) => range.start + (time - range.trimStart) / range.speedRate
  let first = -1
  let last = -1
  const words = cue.words?.flatMap((word, i) => {
    const a = Math.max(start, word.startTime)
    const b = Math.min(end, word.endTime)
    if (b - a < 1e-8) return []
    if (first < 0) first = i
    last = i
    return [{ ...word, startTime: project(a), endTime: project(b) }]
  })
  if (cue.words?.length && !words?.length) return null
  const text = cue.words?.length ? textForWordRange(cue.text, cue.words, first, last + 1) : cue.text
  return { ...cue, text, startTime: project(start), endTime: project(end), ...(words && { words }) }
}

/** Retain trimmed-out entries, even when another visible caption is edited. */
export function sourcesForEdits(state: Bindings, next: SubtitleCue[], timeline: Timeline, keepHidden = true): SubtitleCue[] {
  const byId = new Map(state.subtitles.map(c => [c.id, c]))
  const cached = new Map(state.boundSubtitleSources.map(c => [c.id, c]))
  const nextIds = new Set(next.map(c => c.id))
  const result = keepHidden ? state.boundSubtitleSources.filter(c => !byId.has(c.id) && !nextIds.has(c.id)) : []
  const timing = ranges(timeline)
  for (const cue of next) {
    if (!cue.clipId) continue
    const range = timing.get(cue.clipId)
    if (!range) continue
    const previous = byId.get(cue.id)
    const source = cached.get(cue.id)
    result.push(source && (previous === cue || JSON.stringify(previous) === JSON.stringify(cue))
      ? source : toSource(cue, range))
  }
  return result
}

export function restoreCaptions(timeline: Timeline & Partial<Bindings>): Bindings {
  const timing = ranges(timeline)
  // Older drafts can contain dangling clip IDs. Keep those captions fixed
  // rather than erasing user text or binding it to an unrelated source.
  const subtitles = sortSubtitles((timeline.subtitles ?? []).map(cue => {
    const span = cue.clipId && timing.get(cue.clipId)
    return cue.clipId && (!span || cue.title || cue.startTime < span.start - 1e-7 || cue.endTime > span.end + 1e-7)
      ? { ...cue, clipId: undefined } : cue
  }))
  const cached = new Map((timeline.boundSubtitleSources ?? []).map(c => [c.id, c]))
  for (const cue of subtitles) {
    if (!cue.clipId) cached.delete(cue.id)
    else if (cached.get(cue.id)?.clipId !== cue.clipId) cached.set(cue.id, toSource(cue, timing.get(cue.clipId)!))
  }
  return { subtitles, boundSubtitleSources: Array.from(cached.values()) }
}

export function splitCaptionSources(sources: SubtitleCue[], tailIds: Map<string, string>, clips: TimelineClip[]) {
  const byId = new Map(clips.map(c => [c.id, c]))
  return sources.flatMap(cue => {
    const tailId = cue.clipId && tailIds.get(cue.clipId)
    if (!tailId) return [cue]
    const boundary = byId.get(tailId)!.trimBoundStart!
    if (cue.endTime <= boundary) return [cue]
    if (cue.startTime >= boundary) return [{ ...cue, clipId: tailId }]
    return [cue, { ...cue, id: uid(), clipId: tailId }]
  })
}

export function mergedCaptionSources(
  state: ProjectStore, selected: Set<string>, merged: TimelineClip[], originalStart: number
): SubtitleCue[] {
  const tracks = new Map(state.clips.map(c => [c.id, c.track]))
  const retained = state.boundSubtitleSources.filter(cue => !selected.has(cue.clipId!))
  for (const cue of state.subtitles) {
    if (!cue.clipId || !selected.has(cue.clipId)) continue
    const clip = merged.find(c => c.track === tracks.get(cue.clipId!)) ?? merged[0]
    const range = { ...getClipTimelineRange(clip), start: originalStart }
    retained.push(toSource({ ...cue, clipId: clip.id }, range))
  }
  return retained
}

/** Map timeline-only captions once. Bound captions are projected separately from source time. */
export function remapUnboundCaptions(cues: SubtitleCue[], map: (time: number) => number) {
  return cues.flatMap(cue => {
    if (cue.clipId) return [cue]
    const startTime = map(cue.startTime)
    const endTime = map(cue.endTime)
    if (endTime <= startTime) return []
    const words = cue.words?.map(w => ({ ...w, startTime: map(w.startTime), endTime: map(w.endTime) }))
      .filter(w => w.endTime > w.startTime)
    return [{ ...cue, startTime, endTime, ...(words && { words }) }]
  })
}

/** Called once per document patch. Snapshot restores already carry both views. */
export function withCaptionChanges(state: ProjectStore, patch: Partial<ProjectStore>): Partial<ProjectStore> {
  const clips = patch.clips ?? state.clips
  const operationsByClip = patch.operationsByClip ?? state.operationsByClip
  const ripple = patch.subtitles !== undefined && patch.clips !== undefined && !patch.boundSubtitleSources
  if (patch.subtitles !== undefined && !ripple) {
    if (patch.boundSubtitleSources !== undefined || patch.subtitles === state.subtitles) return patch
    return { ...patch, boundSubtitleSources: sourcesForEdits(state, patch.subtitles, { clips, operationsByClip }) }
  }
  // All timing edits resolve clip overlaps and recompute the timeline duration.
  // Proxy metadata and non-timing sliders don't need to scan the transcript.
  if (!patch.boundSubtitleSources && (!state.boundSubtitleSources.length ||
    clips === state.clips || patch.timelineDuration === undefined)) return patch
  const timing = ranges({ clips, operationsByClip })
  const sources = (patch.boundSubtitleSources ?? state.boundSubtitleSources).filter(c => timing.has(c.clipId!))
  const before = ranges(state)
  const oldSources = new Map(state.boundSubtitleSources.map(c => [c.id, c]))
  const current = new Map(state.subtitles.map(c => [c.id, c]))
  const cues = (patch.subtitles ?? state.subtitles).filter(c => !c.clipId)
  let changed = ripple || sources.length !== state.boundSubtitleSources.length
  for (const source of sources) {
    const span = timing.get(source.clipId!)!
    const old = before.get(source.clipId!)
    if (source === oldSources.get(source.id) && old && old.start === span.start && old.trimStart === span.trimStart &&
        old.trimEnd === span.trimEnd && old.speedRate === span.speedRate) {
      const cue = current.get(source.id)
      if (cue) cues.push(cue)
    } else {
      changed = true
      const visible = visibleCue(source, span)
      if (visible) cues.push(visible)
    }
  }
  if (!changed) return patch
  return { ...patch, subtitles: sortSubtitles(cues), boundSubtitleSources: sources,
    ...(state.selectedSubtitleId && !cues.some(c => c.id === state.selectedSubtitleId) && { selectedSubtitleId: null }) }
}
