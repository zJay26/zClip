import { beforeEach, describe, expect, test, vi } from 'vitest'
import { useProjectStore } from '../stores/project-store'
import { createDefaultOperations } from '../stores/project-store-helpers'
import { getAdjacentClipBoundary } from '../stores/timeline-editing'
import type { TimelineClip } from '@shared/types'
import { isProjectData } from '@shared/project-validation'

function clip(id: string, startTime: number, duration = 4, track: 'video' | 'audio' = 'video', groupId = id): TimelineClip {
  return {
    id, groupId, startTime, duration, track, trackIndex: 0, filePath: `D:\\${id}.mp4`,
    mediaInfo: { filePath: `D:\\${id}.mp4`, duration, width: 640, height: 360, fps: 30,
      videoCodec: 'h264', audioCodec: 'aac', hasVideo: true, hasAudio: true, sampleRate: 48000, fileSize: 1 }
  }
}

function seed(clips: TimelineClip[]) {
  useProjectStore.setState({
    clips, operationsByClip: Object.fromEntries(clips.map((item) => [item.id, createDefaultOperations(item.duration)])),
    timelineDuration: Math.max(...clips.map((item) => item.startTime + item.duration)),
    selectedClipId: clips[0].id, selectedClipIds: [clips[0].id], currentTime: 0,
    sourceFile: clips[0].filePath, mediaInfo: clips[0].mediaInfo
  })
}

describe('everyday timeline editing', () => {
  beforeEach(() => useProjectStore.getState().reset())

  test('splitting preserves muted video, unlinked groups and fades on either side', () => {
    const store = useProjectStore.getState
    seed([{ ...clip('video', 0), embeddedAudioEnabled: false }, clip('audio', 0, 4, 'audio', 'video')])
    useProjectStore.setState({ currentTime: 2, linkedGroups: { video: false }, audioFades: [
      { id: 'in', clipId: 'audio', kind: 'in', startOffset: 0, endOffset: 1 },
      { id: 'out', clipId: 'audio', kind: 'out', startOffset: 3, endOffset: 4 }
    ] })
    const before = store().buildProjectData()
    store().splitClipAtPlayhead()
    expect(store().clips).toHaveLength(4)
    expect(store().clips.filter((item) => item.track === 'video').every((item) => item.embeddedAudioEnabled === false)).toBe(true)
    expect(store().clips.every((item) => store().linkedGroups[item.groupId] === false)).toBe(true)
    const tail = store().clips.find((item) => item.track === 'audio' && item.startTime === 2)!
    expect(store().audioFades).toEqual([before.audioFades![0],
      { id: 'out', clipId: tail.id, kind: 'out', startOffset: 1, endOffset: 2 }])
    expect(isProjectData(store().buildProjectData())).toBe(true)
    store().undo()
    expect(store().clips).toEqual(before.clips)
    expect(store().audioFades).toEqual(before.audioFades)
  })

  test('track removal and addition have independent undo steps that restore displaced clips', () => {
    const store = useProjectStore.getState
    seed([{ ...clip('raised', 0), trackIndex: 1 }])
    useProjectStore.setState({ videoTrackCount: 2 })
    const originalClips = store().clips
    store().removeVideoTrack()
    expect(store().clips[0].trackIndex).toBe(0)
    store().addAudioTrack()
    expect(store().historyPast).toHaveLength(2)
    store().undo()
    expect(store().videoTrackCount).toBe(1)
    store().undo()
    expect(store().clips).toEqual(originalClips)
    expect(store().videoTrackCount).toBe(2)
    store().redo()
    expect(store().clips[0].trackIndex).toBe(0)
  })

  test('the inspector trims both linked tracks, and leaves an unlinked partner alone', () => {
    const store = useProjectStore.getState
    seed([clip('picture', 0), clip('sound', 0, 4, 'audio', 'picture')])
    store().selectClip('picture')
    store().setTrim({ startTime: 1 })
    const trim = (id: string) => store().operationsByClip[id].find((op) => op.type === 'trim')!.params
    expect(trim('picture')).toEqual({ startTime: 1, endTime: 4 })
    expect(trim('sound')).toEqual(trim('picture'))
    useProjectStore.setState({ linkedGroups: { picture: false } })
    store().setTrim({ endTime: 3 })
    expect(trim('sound')).toEqual({ startTime: 1, endTime: 4 })
  })

  test('cut and paste keep the linked partner when only the primary clip is selected', () => {
    const store = useProjectStore.getState
    seed([clip('picture', 0), clip('sound', 0, 4, 'audio', 'picture')])
    store().cutSelectedClips()
    expect(store().clips).toHaveLength(0)
    expect(store().clipboard!.clips).toHaveLength(2)
    store().pasteCopiedClips()
    expect(store().clips.map((item) => item.track).sort()).toEqual(['audio', 'video'])
  })

  test('deselecting the primary changes inspector focus and extreme framing remains saveable', () => {
    const store = useProjectStore.getState
    seed([clip('first', 0), clip('second', 4)])
    store().selectClip('second', 'toggle')
    store().selectClip('second', 'toggle')
    expect(store()).toMatchObject({ selectedClipId: 'first', selectedClipIds: ['first'] })
    store().setTransform({ x: 9876, y: -9876 })
    store().setProjectSettings({ canvas: { ...store().projectSettings.canvas, preset: 'custom', width: 50000, height: 0 } })
    expect(store().projectSettings.canvas).toMatchObject({ width: 16384, height: 16 })
    expect(isProjectData(store().buildProjectData())).toBe(true)
  })

  test('merge exports internal transitions, audio fades and canvas, and protects other sources', async () => {
    const store = useProjectStore.getState
    seed([clip('left', 0), clip('right', 4), clip('other', 8)])
    useProjectStore.setState({ selectedClipIds: ['left', 'right'],
      transitions: [{ id: 'cut', leftClipId: 'left', rightClipId: 'right', type: 'crossfade', startOffset: -0.5, endOffset: 0.5 }],
      audioFades: [{ id: 'fade', clipId: 'right', kind: 'out', startOffset: 3, endOffset: 4 }]
    })
    const before = store()
    const api = { showSaveDialog: vi.fn(async () => '/merged.mp4'), startExport: vi.fn(async () => ({ success: false, error: 'disk full' })) }
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    const merging = store().mergeSelectedClips()
    await store().mergeSelectedClips()
    await merging
    expect(api.showSaveDialog).toHaveBeenCalledTimes(1)
    expect(api.startExport).toHaveBeenCalledWith(expect.objectContaining({
      transitions: before.transitions, audioFades: before.audioFades, otherSourcePaths: [before.clips[2].filePath],
      exportOptions: expect.objectContaining({ projectSettings: before.projectSettings })
    }))
    expect(store()).toMatchObject({ clips: before.clips, exporting: false, merging: false, toast: { type: 'error' } })
  })

  test('copy/paste preserves internal transitions, fades, links and independent effect IDs through undo/redo', () => {
    seed([clip('left', 0), clip('right', 4), clip('audio', 0, 4, 'audio', 'left')])
    useProjectStore.setState({
      transitions: [{ id: 'cut', leftClipId: 'left', rightClipId: 'right', type: 'wipeleft', startOffset: -0.3, endOffset: 0.7 }],
      audioFades: [{ id: 'fade', clipId: 'audio', kind: 'in', startOffset: 0, endOffset: 1 }]
    })
    const original = useProjectStore.getState().buildProjectData()
    useProjectStore.getState().selectAllClips()
    expect(useProjectStore.getState().projectDirty).toBe(false)
    useProjectStore.getState().copySelectedClips()
    useProjectStore.getState().setCurrentTime(8)
    useProjectStore.getState().pasteCopiedClips()
    const pasted = useProjectStore.getState()
    expect(pasted.clips).toHaveLength(6)
    expect(pasted.transitions).toHaveLength(2)
    expect(pasted.transitions[1]).toMatchObject({ type: 'wipeleft', startOffset: -0.3, endOffset: 0.7 })
    expect(pasted.transitions[1].id).not.toBe('cut')
    expect(pasted.selectedClipIds).toContain(pasted.transitions[1].leftClipId)
    expect(pasted.selectedClipIds).toContain(pasted.transitions[1].rightClipId)
    expect(pasted.audioFades).toHaveLength(2)
    expect(pasted.audioFades[1].id).not.toBe('fade')
    expect(pasted.selectedClipIds).toContain(pasted.audioFades[1].clipId)
    expect(pasted.clips[3].groupId).toBe(pasted.clips[5].groupId)
    pasted.undo()
    expect(useProjectStore.getState().transitions).toEqual(original.transitions)
    expect(useProjectStore.getState().audioFades).toEqual(original.audioFades)
    useProjectStore.getState().redo()
    expect(useProjectStore.getState().transitions).toEqual(pasted.transitions)
  })

  test('partial copy omits transitions whose other clip is not copied', () => {
    seed([clip('left', 0), clip('right', 4)])
    useProjectStore.setState({ transitions: [{ id: 'cut', leftClipId: 'left', rightClipId: 'right', type: 'crossfade', startOffset: -0.5, endOffset: 0.5 }] })
    useProjectStore.getState().copySelectedClips()
    expect(useProjectStore.getState().clipboard?.transitions).toEqual([])
  })

  test('merging the middle of a track keeps the transitions to its neighbors editable', async () => {
    const store = useProjectStore.getState
    seed([clip('before', 0), clip('left', 4), clip('right', 8), clip('after', 12)])
    const transitions = [['before', 'left'], ['left', 'right'], ['right', 'after']].map(([leftClipId, rightClipId]) =>
      ({ id: leftClipId, leftClipId, rightClipId, type: 'crossfade' as const, startOffset: -0.4, endOffset: 0.4 }))
    useProjectStore.setState({ transitions, selectedClipIds: ['left', 'right'] })
    Object.defineProperty(window, 'api', { configurable: true, value: {
      showSaveDialog: vi.fn(async () => '/merged.mp4'), startExport: vi.fn(async () => ({ success: true })),
      getMediaInfo: vi.fn(async () => ({ success: true, data: { ...store().clips[0].mediaInfo, filePath: '/merged.mp4', duration: 8 } }))
    } })
    await store().mergeSelectedClips()
    const merged = store().clips.find((item) => item.filePath === '/merged.mp4')!
    expect(store().transitions.map((item) => [item.leftClipId, item.rightClipId])).toEqual([['before', merged.id], [merged.id, 'after']])
    store().undo()
    expect(store().transitions).toEqual(transitions)
  })

  test.each(['close all', 'ripple delete'])('%s maps both subtitle boundaries and restores cues on undo', (action) => {
    const store = useProjectStore.getState
    const first = clip('first', 0, 2)
    const last = clip('last', 5, 3)
    seed(action === 'close all' ? [first, last] : [clip('remove', 2, 3), first, last])
    const subtitles = [[1, 2.5], [3, 4], [4.5, 6], [6, 7]].map(([startTime, endTime], i) =>
      ({ id: String(i), text: String(i), startTime, endTime }))
    useProjectStore.setState({ subtitles })
    if (action === 'close all') store().removeTimelineGaps()
    else store().deleteSelectedClips({ closeGap: true })
    expect(store().subtitles.map((cue) => [cue.id, cue.startTime, cue.endTime])).toEqual([
      ['0', 1, 2], ['2', 2, 3], ['3', 3, 4]
    ])
    store().undo()
    expect(store().subtitles).toEqual(subtitles)
    store().redo()
    expect(store().subtitles).toHaveLength(3)
  })

  test('a subtitle spanning multiple gaps remains one cue and nonadjacent clips can merge', () => {
    const store = useProjectStore.getState
    seed([clip('a', 0, 2), clip('b', 4, 1), clip('c', 7, 1)])
    useProjectStore.setState({ selectedClipIds: ['a', 'c'], subtitles: [{ id: 'cue', text: 'across', startTime: 1, endTime: 8 }] })
    expect(store().getMergeSelectionState().canMerge).toBe(true)
    store().removeTimelineGaps()
    expect(store().subtitles).toEqual([{ id: 'cue', text: 'across', startTime: 1, endTime: 4 }])
  })

  test('ripple deletion removes a linked pair once and shifts all later tracks together', () => {
    seed([clip('left', 0), clip('audio', 0, 4, 'audio', 'left'), clip('right', 4), clip('tail-audio', 4, 4, 'audio', 'right')])
    useProjectStore.setState({ currentTime: 7, playing: true })
    useProjectStore.getState().deleteSelectedClips({ closeGap: true })
    const result = useProjectStore.getState()
    expect(result.clips.map((item) => [item.id, item.startTime])).toEqual([['right', 0], ['tail-audio', 0]])
    expect(result.currentTime).toBe(3)
    expect(result.playing).toBe(false)
    expect(result.historyPast).toHaveLength(1)
    result.undo()
    expect(useProjectStore.getState().clips).toHaveLength(4)
    expect(useProjectStore.getState().currentTime).toBe(7)
  })

  test('ripple deletion never removes time occupied by background audio or closes unrelated gaps', () => {
    seed([clip('remove', 2), clip('music', 3, 2, 'audio'), clip('later', 10)])
    useProjectStore.getState().deleteSelectedClips({ closeGap: true })
    expect(useProjectStore.getState().clips.map((item) => [item.id, item.startTime])).toEqual([['music', 2], ['later', 8]])
  })

  test('gap removal uses trimmed, speed-adjusted durations and is a no-op without gaps', () => {
    seed([clip('first', 2, 8), clip('second', 9)])
    useProjectStore.setState({ operationsByClip: {
      first: [{ id: 'trim', type: 'trim', enabled: true, params: { startTime: 2, endTime: 6 } },
        { id: 'speed', type: 'speed', enabled: true, params: { rate: 2 } }], second: []
    }, currentTime: 6 })
    useProjectStore.getState().removeTimelineGaps()
    const result = useProjectStore.getState()
    expect(result.clips.map((item) => item.startTime)).toEqual([0, 2])
    expect(result.timelineDuration).toBe(6)
    expect(result.currentTime).toBe(2)
    result.removeTimelineGaps()
    expect(useProjectStore.getState()).toBe(result)
    result.undo()
    expect(useProjectStore.getState().clips.map((item) => item.startTime)).toEqual([2, 9])
  })

  test('deleting everything stops playback, clamps the playhead, and remains undoable', () => {
    seed([clip('only', 0)])
    useProjectStore.setState({ currentTime: 3, playing: true })
    useProjectStore.getState().deleteSelectedClips()
    expect(useProjectStore.getState()).toMatchObject({ clips: [], currentTime: 0, playing: false, timelineDuration: 0, projectDirty: true })
    useProjectStore.getState().undo()
    expect(useProjectStore.getState().clips).toHaveLength(1)
  })

  test('selection changes do not mark a document dirty or add history', () => {
    seed([clip('first', 0), clip('second', 4)])
    useProjectStore.getState().selectAllClips()
    expect(useProjectStore.getState().selectedClipIds).toHaveLength(2)
    useProjectStore.getState().clearSelection()
    expect(useProjectStore.getState()).toMatchObject({ selectedClipIds: [], projectDirty: false, historyPast: [] })
  })

  test('cut navigation skips near-equal boundaries and clamps at both ends', () => {
    const clips = [clip('one', 0), clip('two', 4)]
    expect(getAdjacentClipBoundary(clips, {}, 3.9999, 1, 30)).toBe(8)
    expect(getAdjacentClipBoundary(clips, {}, 4.0001, -1, 30)).toBe(0)
    expect(getAdjacentClipBoundary(clips, {}, 8, 1, 30)).toBe(8)
    expect(getAdjacentClipBoundary(clips, {}, 0, -1, 30)).toBe(0)
  })
})
