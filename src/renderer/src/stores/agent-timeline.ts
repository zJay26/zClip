import type { EditorCommand } from '@shared/agent-types'
import { getClipTimelineRange } from '@shared/timeline-utils'
import { getEligibleTransitionCuts } from '@shared/transition-utils'
import type { ProjectStore } from './project-store-types'
import { validBatchRanges } from '@shared/export-batch'

/** Bounded, path-free context for assistants. Absolute source paths and transcript words aren't needed here. */
export function inspectTimeline(s: ProjectStore, q: Extract<EditorCommand, {type:'inspect_timeline'}>) {
  const { startTime = 0, endTime = s.timelineDuration, offset = 0, limit = 40 } = q
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime < 0 || startTime > endTime ||
    !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new Error('Invalid window or page')
  }
  const visible = (start: number, end: number) => startTime === endTime ? start <= startTime && startTime < end :
    start < endTime && end > startTime
  const page = <T,>(items: T[]) => items.slice(offset, offset + limit)
  const missing = new Set(s.missingMediaPaths)
  const clips = s.clips.map(c => ({ c, r: getClipTimelineRange(c, s.operationsByClip) }))
    .filter(({ r }) => visible(r.start, r.end))
    .sort((a, b) => a.r.start - b.r.start || a.c.trackIndex - b.c.trackIndex)
  const cues = s.subtitles.filter(c => visible(c.startTime, c.endTime))
  const cuts = getEligibleTransitionCuts(s.clips, s.operationsByClip)
    .filter(c => c.boundary >= startTime && c.boundary <= endTime)
  const fps = s.projectSettings.frameRate ?? 30
  const effects = new Map(s.transitions.map(t => [t.leftClipId,t]))
  return {
    documentId: s.documentId, documentRevision: s.documentRevision, duration: s.timelineDuration,
    fps, canvas: s.projectSettings.canvas, currentTime: s.currentTime, selectedClipIds: s.selectedClipIds.slice(0,100),
    missingCount: missing.size, total: { clips: clips.length, cues: cues.length, cuts: cuts.length },
    offset, nextOffset: Math.max(clips.length, cues.length, cuts.length) > offset + limit ? offset + limit : null,
    clips: page(clips).map(({ c, r }) => ({
      id: c.id, groupId: c.groupId, linked: s.linkedGroups[c.groupId] !== false,
      name: c.filePath.split(/[\\/]/).pop(), missing: missing.has(c.filePath), track: c.track, trackIndex: c.trackIndex,
      isImage: !!c.mediaInfo.isImage, ...r, startFrame: Math.round(r.start * fps), endFrame: Math.round(r.end * fps),
      effects: (s.operationsByClip[c.id] ?? []).filter(op => op.enabled && op.type !== 'trim')
        .map(({ type, params }) => ({ type, params })),
      fades: s.audioFades.filter(f => f.clipId === c.id)
    })),
    cues: page(cues).map(({ id, startTime, endTime, clipId, text, title }) =>
      ({ id, startTime, endTime, clipId, title, ...(q.includeText && { text: text.slice(0, 500) }) })),
    cuts: page(cuts).map(({ left, right, boundary }) =>
      ({ leftClipId: left.id, rightClipId: right.id, time: boundary, transition: effects.get(left.id) }))
  }
}

/** All times are in the input timeline. Later cuts are split first so earlier IDs and timestamps remain stable. */
export function cutRanges(get: () => ProjectStore, cmd: Extract<EditorCommand,{type:'cut_ranges'}>) {
  const s = get()
  const target = s.clips.find(c => c.id === cmd.clipId)
  if (!target || !validBatchRanges(cmd.ranges, s.timelineDuration)) throw new Error('Invalid clip or cut ranges')
  const { start, end } = getClipTimelineRange(target, s.operationsByClip)
  const ranges = cmd.ranges.slice().sort((a,b) => b.startTime - a.startTime)
  let cursor = end
  const deleting: string[] = []
  function split(time: number) {
    const result = get().splitClipAtTime(time, cmd.clipId, { recordHistory: false })
    if (!result.ok) throw new Error(result.error || 'Cannot split clip')
    const right = get().clips.find(c => result.createdClipIds.includes(c.id) && c.track === target!.track &&
      c.trackIndex === target!.trackIndex)
    if (!right) throw new Error('Split produced no matching right clip')
    return right.id
  }
  for (const range of ranges) {
    if (range.startTime < start || range.endTime > cursor + 1e-7) throw new Error('Cut ranges overlap or exceed the clip')
    if (range.endTime < cursor - 1e-7) split(range.endTime)
    deleting.push(range.startTime <= start + 1e-7 ? target.id : split(range.startTime))
    cursor = range.startTime
  }
  const deletedClipIds = get().deleteClipsByIds(deleting, { recordHistory: false, closeGap: cmd.closeGap !== false })
  return { summary: 'Removed ' + ranges.length + ' ranges', data: { deletedClipIds }, focusTime: Math.min(cursor, get().timelineDuration) }
}
