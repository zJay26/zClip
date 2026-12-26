import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createProjectStore } from '../stores/project-store'
import { createDefaultOperations, takeSnapshot } from '../stores/project-store-helpers'
import { mapTranscriptSegmentsToTimeline } from '@shared/transcript-timing'
import { isProjectData } from '@shared/project-validation'
import type { ProjectData, SubtitleCue, TimelineClip, TimelineExportPayload } from '@shared/types'

const store = createProjectStore()
const project = store.getState

function clip(id: string, startTime = 0, duration = 10): TimelineClip {
  const filePath = 'D:/test/' + id + '.mp4'
  return {
    id, filePath, startTime, duration, groupId: id, trackIndex: 0, track: 'video',
    mediaInfo: { filePath, duration, fps: 30, width: 1280, height: 720, hasVideo: true, hasAudio: true,
      fileSize: 100, videoCodec: 'h264', audioCodec: 'aac', sampleRate: 48000 }
  }
}

function data(clips = [clip('a')], subtitles: SubtitleCue[] = []): ProjectData {
  return { ...project().buildProjectData(), schemaVersion: 1, clips, subtitles, boundSubtitleSources: undefined,
    operationsByClip: Object.fromEntries(clips.map(c => [c.id, createDefaultOperations(c.duration)])) }
}

const fixed: SubtitleCue = { id: 'fixed', text: 'fixed', startTime: 0, endTime: 1 }
const linked: SubtitleCue = {
  id: 'linked', clipId: 'a', text: 'one two three', startTime: 2, endTime: 5,
  words: ['one', 'two', 'three'].map((text, i) => ({ text, startTime: 2 + i, endTime: 3 + i }))
}

beforeEach(() => {
  project().reset()
  project().restoreProjectData(data([clip('a')], [fixed, linked]))
})
afterEach(() => {
  project().reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('media-time caption bindings', () => {
  it('keeps fixed captions stationary and tracks speed, move, trim, reopen and re-extension', () => {
    project().moveClip('a', { startTime: 4 })
    project().setSpeed(2)
    expect(project().subtitles).toMatchObject([fixed, { startTime: 5, endTime: 6.5 }])
    project().setClipTrimById('a', { startTime: 3, endTime: 4 })
    expect(project().subtitles[1]).toMatchObject({ text: 'two', startTime: 4, endTime: 4.5, words: [
      { text: 'two', startTime: 4, endTime: 4.5 }
    ] })
    project().setClipTrimById('a', { startTime: 7, endTime: 10 })
    expect(project().subtitles).toEqual([fixed])
    const d = project().buildProjectData()
    expect(d).toMatchObject({ schemaVersion: 2, minReaderVersion: 2, boundSubtitleSources: [linked] })
    expect(isProjectData(d)).toBe(true)
    project().restoreProjectData(d)
    project().setClipTrimById('a', { startTime: 0 })
    expect(project().subtitles[1]).toMatchObject({ text: linked.text, startTime: 5, endTime: 6.5 })
    expect(project().subtitles[1].words?.map(w => w.startTime)).toEqual([5, 5.5, 6])
  })

  it('splits the source cue, ripples and rebinds the tail, and preserves redo', () => {
    const id = project().splitClipAtTime(3, 'a').createdClipIds[0]
    expect(project().subtitles).toMatchObject([fixed,
      { text: 'one', startTime: 2, endTime: 3, clipId: 'a' },
      { text: 'two three', startTime: 3, endTime: 5, clipId: id }])
    project().deleteClipsByIds(['a'], { closeGap: true })
    const after = project().subtitles
    // The entire fixed cue lies inside the three seconds removed by ripple delete.
    expect(after.map(c => c.clipId)).toEqual([id])
    expect(after.find(c => c.clipId)).toMatchObject({ startTime: 0, endTime: 2, clipId: id,
      words: [{ text: 'two', startTime: 0 }, { text: 'three', startTime: 1 }] })
    expect(project().timelineDuration).toBe(7)
    project().undo()
    project().undo()
    expect(project().subtitles).toEqual([fixed, linked])
    project().redo()
    project().redo()
    expect(project().subtitles).toEqual(after)
    expect(isProjectData(project().buildProjectData())).toBe(true)
  })

  it('moves the late caption in a ten-second project when deleting the middle two seconds', () => {
    const late = { id: 'late', clipId: 'c', startTime: 8, endTime: 9, text: 'late' }
    project().restoreProjectData(data([clip('a', 0, 2), clip('b', 2, 2), clip('c', 4, 6)], [late]))
    project().deleteClipsByIds(['b'], { closeGap: true })
    expect(project().subtitles).toMatchObject([{ startTime: 6, endTime: 7 }])
    expect(project().timelineDuration).toBe(8)
    project().moveClip('c', { startTime: 20 })
    project().removeTimelineGaps()
    expect(project().subtitles).toMatchObject([{ startTime: 6, endTime: 7 }])
  })

  it('copies source bindings to fresh IDs and drops them on deletion', () => {
    project().copySelectedClips()
    project().setCurrentTime(10)
    project().pasteCopiedClips()
    const copied = project().selectedClipId!
    expect(project().subtitles).toMatchObject([fixed, linked, { startTime: 12, endTime: 15, clipId: copied }])
    expect(project().subtitles[2].id).not.toBe(linked.id)
    project().deleteClipsByIds([copied])
    expect(project().subtitles).toEqual([fixed, linked])
    expect(project().boundSubtitleSources).toEqual([linked])
  })

  it('projects only the surviving words when transcribing a partial sentence', () => {
    const result = mapTranscriptSegmentsToTimeline([{
      id: 'segment', text: '第一，第二，第三。', start: 0, end: 3, words: ['第一', '第二', '第三'].map((text, i) => ({ text, start: i, end: i + 1 }))
    }], { id: 'a', trimStart: 1, trimEnd: 2, startTime: 0, speedRate: 2 } as Parameters<typeof mapTranscriptSegmentsToTimeline>[1])
    expect(result).toMatchObject([{ text: '第二，', words: [{ text: '第二', startTime: 0, endTime: 0.5 }] }])
  })

  it('shares immutable records across edits, but isolates the serialized document and dry-run history', () => {
    const snap = takeSnapshot(project())
    const isolated = createProjectStore().getState
    expect(project().beginHistoryTransaction()).toBe(true)
    expect(isolated().beginHistoryTransaction()).toBe(true)
    project().setVolume(50, { recordHistory: false })
    project().commitHistoryTransaction()
    isolated().rollbackHistoryTransaction()
    expect(project().historyPast[0].subtitles).toBe(snap.subtitles)
    expect(project().historyPast[0].clips).toBe(project().clips)
    expect(project().operationsByClip.a).not.toBe(snap.operationsByClip.a)
    const saved = project().buildProjectData()
    saved.subtitles![0].text = 'external modification'
    project().undo()
    expect(project().subtitles[0].text).toBe('fixed')
  })
})

function delayed<T>() {
  let finish!: (value: T) => void
  const promise = new Promise<T>(resolve => { finish = resolve })
  return { promise, finish }
}

it.each(['edit', 'cancel', 'reset'])('discards a late project probe after %s', async scenario => {
  const probe = delayed<{ success: boolean; data: TimelineClip['mediaInfo'] }>()
  const clearAutosave = vi.fn()
  vi.stubGlobal('api', {
    openProjectFile: async () => ({ success: true, data: data([clip('b')]) }),
    getMediaInfo: () => probe.promise, clearAutosave
  })
  const task = project().openProjectFromPath('D:/test/b.zclip')
  await Promise.resolve()
  expect(project().loadingProject).toBe(true)
  if (scenario === 'edit') project().setProjectSettings({ frameRate: 24 })
  if (scenario === 'cancel') project().cancelProjectLoad()
  if (scenario === 'reset') project().reset()
  probe.finish({ success: true, data: clip('b').mediaInfo })
  expect(await task).toBe(false)
  expect(project().loading).toBe(false)
  expect(project().clips.map(c => c.id)).toEqual(scenario === 'reset' ? [] : ['a'])
  if (scenario === 'edit') expect(project().projectDirty).toBe(true)
  expect(clearAutosave).not.toHaveBeenCalled()
})

it('appends consecutive video and audio on track zero and cancels late imports', async () => {
  project().reset()
  const probe = delayed<{ success: boolean; data: TimelineClip['mediaInfo'] }>()
  vi.stubGlobal('api', {
    getMediaInfo: (file: string) => file.includes('slow') ? probe.promise : Promise.resolve({ success: true, data: { ...clip('a').mediaInfo, filePath: file } }),
    preparePlayback: async () => ({ success: false })
  })
  await project().loadFiles(['a.mp4', 'b.mp4', 'c.mp4'])
  for (const type of ['video', 'audio']) {
    expect(project().clips.filter(c => c.track === type).map(c => [c.startTime, c.trackIndex])).toEqual([[0, 0], [10, 0], [20, 0]])
  }
  const controller = new AbortController()
  const task = project().loadFiles(['slow.mp4'], { atomic: true, signal: controller.signal })
  await Promise.resolve()
  await Promise.resolve()
  controller.abort()
  probe.finish({ success: true, data: clip('slow').mediaInfo })
  expect(await task).toMatchObject({ createdClipIds: [], error: 'Import cancelled' })
  expect(project().clips).toHaveLength(6)
})

it('keeps split boundaries when relinking and rejects proxy results after undo', async () => {
  const oldPath = clip('a').filePath
  const replacement = clip('replacement', 0, 12)
  const pending = delayed<{ success: boolean; playbackPath: string }>()
  const preparing = delayed<void>()
  const getMediaInfo = vi.fn()
    .mockResolvedValueOnce({ success: true, data: clip('replacement', 0, 3).mediaInfo })
    .mockResolvedValueOnce({ success: true, data: replacement.mediaInfo })
  vi.stubGlobal('api', {
    openFile: async () => replacement.filePath, getMediaInfo,
    preparePlayback: () => { preparing.finish(); return pending.promise }
  })
  project().splitClipAtTime(4, 'a')
  store.setState({ missingMediaPaths: [oldPath] })
  expect(await project().relinkMissingMedia()).toBe(false)
  expect(project().missingMediaPaths).toEqual([oldPath])
  const relink = project().relinkMissingMedia()
  await preparing.promise
  expect(project().missingMediaPaths).toEqual([])
  expect(project().clips.map(c => [c.trimBoundStart, c.trimBoundEnd])).toEqual([[0, 4], [4, 10]])
  expect(isProjectData(project().buildProjectData())).toBe(true)
  project().undo()
  pending.finish({ success: true, playbackPath: 'proxy.mp4' })
  expect(await relink).toBe(false)
  expect(project().missingMediaPaths).toEqual([oldPath])
  expect(project().clips.every(c => c.filePath === oldPath && !c.mediaInfo.playbackPath)).toBe(true)
  project().deleteClipsByIds(project().clips.map(c => c.id))
  expect(project().missingMediaPaths).toEqual([])
  project().undo()
  expect(project().missingMediaPaths).toEqual([oldPath])
})

it('merges internal effects and reassigns editable captions, preserving a boundary transition', async () => {
  const fade = { id: 'fade', kind: 'in' as const, clipId: 'a', startOffset: 0, endOffset: 1 }
  const inside = { id: 'x', type: 'crossfade' as const, leftClipId: 'a', rightClipId: 'b', startOffset: -0.5, endOffset: 0.5 }
  const outside = { ...inside, id: 'y', leftClipId: 'b', rightClipId: 'c' }
  project().restoreProjectData({ ...data([clip('a'), clip('b', 10), clip('c', 20)], [fixed, linked]),
    transitions: [inside, outside], audioFades: [fade] })
  project().selectClip('b', 'add')
  const startExport = vi.fn(async (_request: TimelineExportPayload) => ({ success: true }))
  vi.stubGlobal('api', {
    showSaveDialog: async () => 'D:/test/merged.mp4', startExport,
    getMediaInfo: async () => ({ success: true, data: clip('merged', 0, 20).mediaInfo })
  })
  await project().mergeSelectedClips()
  expect(startExport).toHaveBeenCalledWith(expect.objectContaining({
    transitions: [inside], audioFades: [fade],
    exportOptions: expect.objectContaining({ projectSettings: expect.objectContaining({ frameRate: 30 }), subtitleMode: 'none' })
  }))
  const id = project().selectedClipId
  expect(id).not.toBe('a')
  expect(project().subtitles[1]).toMatchObject({ ...linked, clipId: id })
  expect(project().transitions).toMatchObject([{ ...outside, leftClipId: id }])
  expect(isProjectData(project().buildProjectData())).toBe(true)
  project().undo()
  expect(project().subtitles).toEqual([fixed, linked])
})
