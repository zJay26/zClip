import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { EditorCommand } from '@shared/agent-types'
import { DEFAULT_AGENT_SETTINGS } from '@shared/agent-types'
import { isProjectData } from '@shared/project-validation'
import { DEFAULT_SUBTITLE_STYLE, parseSrt } from '@shared/subtitle-utils'
import type { OperationType, TimelineClip } from '@shared/types'
import { buildAgentProjectStateSummary, executeAgentCommand } from '../stores/agent-commands'
import { useProjectStore } from '../stores/project-store'
import { registerProjectDraft } from '../stores/project-drafts'
import { createDefaultOperations, takeSnapshot } from '../stores/project-store-helpers'

const state = useProjectStore.getState
const run = executeAgentCommand

function clip(id: string, startTime: number, duration = 4, track: TimelineClip['track'] = 'video',
  groupId = id, trackIndex = 0): TimelineClip {
  const filePath = `D:\\media\\${groupId}.mp4`
  return {
    id, groupId, filePath, track, trackIndex, startTime, duration,
    mediaInfo: { duration, filePath, hasAudio: true, hasVideo: true, width: 640, height: 360, fps: 30,
      videoCodec: 'h264', audioCodec: 'aac', sampleRate: 48000, fileSize: 200 }
  }
}

function seed(clips = [clip('v', 0), clip('a', 0, 4, 'audio', 'v'), clip('next', 4)]) {
  state().restoreProjectData({
    ...state().buildProjectData(), clips, currentTime: 1,
    operationsByClip: Object.fromEntries(clips.map((c) => [c.id, createDefaultOperations(c.duration)]))
  }, 'D:\\draft.zclip')
}

function op(id: string, type: OperationType) {
  return state().operationsByClip[id].find((item) => item.type === type)!
}

async function succeeds(command: EditorCommand) {
  const result = await run(command)
  expect(result.ok, result.error).toBe(true)
  expect(result.canUndo).toBe(state().historyPast.length > 0)
  return result
}

beforeEach(() => {
  state().reset()
  seed()
})
afterEach(() => {
  vi.restoreAllMocks()
  state().clearToast()
})

describe('external editing workflow', () => {
  const commands: EditorCommand[] = [
    { type: 'cut_ranges', clipId: 'v', ranges: [{ startTime: 0.5, endTime: 1 }, { startTime: 2, endTime: 3 }] },
    { type: 'add_subtitle', startTime: 0, endTime: 1, text: '开场',
      title: { x: 50, y: 30, bold: true, fontSize: 36, fontColor: '#FFFFFF', backgroundOpacity: 30, backgroundColor: '#000000' } }
  ]
  const guard = () => ({ expectedDocumentId: state().documentId, expectedRevision: state().documentRevision })

  test('dry run and composited preview are isolated, multi-cut edits linked media and undoes in one step', async () => {
    const original = state()
    const plan = { ...guard(), commands }
    const diff = await run({ type: 'batch_edit', ...plan, dryRun: true }, { readOnly: true })
    expect(diff).toMatchObject({ ok: true, mutated: false, data: { durationDelta: -1.5, after: { cues: 1, clips: 7 } } })
    const preview = await run({ type: 'get_export_snapshot', ...guard(), previewCommands: commands }, { readOnly: true })
    expect(isProjectData(preview.data)).toBe(true)
    expect(state()).toBe(original)
    const applied = await succeeds({ type: 'batch_edit', ...plan })
    expect(applied.mutated).toBe(true)
    expect(state().clips.find(c => c.id === 'next')?.startTime).toBe(2.5)
    expect(state().historyPast).toHaveLength(1)
    const read = (await succeeds({ type: 'inspect_timeline', limit: 1 })).data
    expect(read).toMatchObject({ nextOffset: 1, duration: 6.5, cues: [{ title: { x: 50 } }] })
    expect(JSON.stringify(read)).not.toContain('开场')
    expect(JSON.stringify(read)).not.toContain('media\\\\')
    expect((await run({ type: 'batch_edit', ...plan })).error).toMatch(/stale/i)
    expect((await run({ type: 'batch_edit', ...plan, expectedDocumentId: 'another', expectedRevision: undefined })).ok).toBe(false)
    await succeeds({ type: 'undo' })
    expect(state().clips).toEqual(original.clips)
    expect(state().subtitles).toHaveLength(0)
  })

  test('a bad cut or query fails at its step without leaving split fragments', async () => {
    const original = takeSnapshot(state())
    const invalid: EditorCommand = { type: 'cut_ranges', clipId: 'v',
      ranges: [{ startTime: 1, endTime: 2 }, { startTime: 1.5, endTime: 3 }] }
    for (const dryRun of [true, false]) {
      expect((await run({type:'batch_edit', dryRun, commands:[commands[1], invalid]})).ok).toBe(false)
      expect((await run({type:'batch_edit', dryRun, commands:[{type:'inspect_timeline',limit:0}]})).ok).toBe(false)
      expect(takeSnapshot(state())).toEqual(original)
      expect(state().historyPast).toHaveLength(0)
    }
  })

  test('committing a pending local draft invalidates old plans and protects undo and export', async () => {
    for (const create of [(): EditorCommand => ({type:'undo'}),
      (): EditorCommand => ({type:'get_export_snapshot', commitDrafts:true, ...guard()}),
      (): EditorCommand => ({type:'batch_edit',commands,...guard()})]) {
      const before = state().documentRevision
      const draft = vi.fn(() => {
        useProjectStore.setState({documentRevision:before+1})
        return true
      })
      const unregister = registerProjectDraft(draft)
      try {
        await succeeds({type:'get_export_snapshot'})
        expect(draft).not.toHaveBeenCalled()
        expect((await run(create())).ok).toBe(false)
        expect(draft).toHaveBeenCalledOnce()
      } finally { unregister() }
    }
  })
})

describe('subtitle editing', () => {
  const input = { startTime: 1, endTime: 3, text: 'Hello', speaker: 'A', clipId: 'v',
    words: [{ startTime: 1, endTime: 2, text: 'Hello', confidence: 0.9 }] }
  const srt = '1\n00:00:02,250 --> 00:00:04,000\n早上好\n第二行'

  test('CRUD, filtered queries, read-only SRT export, and selection work on a legacy project', async () => {
    const { subtitles: _cues, subtitleStyle: _style, ...legacy } = state().buildProjectData()
    state().restoreProjectData(legacy)
    expect(state()).toMatchObject({ subtitles: [], subtitleStyle: DEFAULT_SUBTITLE_STYLE, selectedSubtitleId: null })
    const [id] = (await succeeds({ type: 'add_subtitle', ...input })).affectedSubtitleIds
    expect(id).toBeTruthy()
    state().selectSubtitle(id)
    expect(state()).toMatchObject({ selectedSubtitleId: id, selectedClipId: null, selectedClipIds: [], selectedTransitionId: null })
    expect(buildAgentProjectStateSummary(state())).toMatchObject({ subtitles: [{ id, ...input }], selectedSubtitleId: id })
    expect((await succeeds({ type: 'select_clips', clipIds: ['v'] })).affectedSubtitleIds).toEqual([id])
    expect(state().selectedSubtitleId).toBeNull()
    expect(await succeeds({ type: 'update_subtitle', subtitleId: id, text: 'World' })).toMatchObject({ affectedSubtitleIds: [id] })
    expect(await run({ type: 'list_subtitles', query: 'WORLD' }, { readOnly: true })).toMatchObject({ ok: true, mutated: false, data: [{ id, text: 'World' }] })
    const exported = await run({ type: 'export_srt' }, { readOnly: true })
    expect(parseSrt(String(exported.data))).toEqual([{ startTime: 1, endTime: 3, text: 'World' }])
    expect(await run({ type: 'delete_subtitles', subtitleIds: [id, 'missing'] })).toMatchObject({ ok: false, affectedSubtitleIds: [] })
    expect((await succeeds({ type: 'delete_subtitles', subtitleIds: [id, id] })).affectedSubtitleIds).toEqual([id])
    expect(state().subtitles).toEqual([])
    expect((await succeeds({ type: 'undo' })).affectedSubtitleIds).toEqual([id])
    expect((await succeeds({ type: 'redo' })).affectedSubtitleIds).toEqual([id])
  })

  test('imports with offset as one edit, replaces atomically, and reports added and removed IDs', async () => {
    const [original] = (await succeeds({ type: 'add_subtitle', ...input })).affectedSubtitleIds
    const [added] = (await succeeds({ type: 'import_srt', content: srt, offsetSeconds: -1 })).affectedSubtitleIds
    expect(state().subtitles[1]).toEqual({ id: added, startTime: 1.25, endTime: 3, text: '早上好\n第二行' })
    expect(state().historyPast).toHaveLength(2)
    const replaced = await succeeds({ type: 'import_srt', content: srt, replace: true })
    const replacement = state().subtitles[0].id
    expect(new Set(replaced.affectedSubtitleIds)).toEqual(new Set([original, added, replacement]))
    for (const command of [
      { type: 'import_srt', content: 'broken', replace: true },
      { type: 'replace_subtitles', cues: [{ ...input, endTime: 0 }] },
      { type: 'set_subtitle_style', style: { fontSize: 8 } }
    ] as EditorCommand[]) expect(await run(command)).toMatchObject({ ok: false, affectedSubtitleIds: [] })
    expect(state().subtitles.map(c => c.id)).toEqual([replacement])
    expect((await succeeds({ type: 'replace_subtitles', cues: [] })).affectedSubtitleIds).toEqual([replacement])
    expect(state().historyPast).toHaveLength(4)
    expect(isProjectData(state().buildProjectData())).toBe(true)
  })

  test('undoes and redoes a mixed batch as one edit and rolls back subtitle data, style, selection and history', async () => {
    const [id] = (await succeeds({ type: 'add_subtitle', ...input })).affectedSubtitleIds
    state().selectSubtitle(id)
    const commands: EditorCommand[] = [
      { type: 'update_subtitle', subtitleId: id, speaker: '乙' }, { type: 'set_subtitle_style', style: { position: 'top', marginV: 99 } },
      { type: 'import_srt', content: srt }, { type: 'select_clips', clipIds: ['next'] }
    ]
    const edited = await succeeds({ type: 'batch_edit', commands })
    const ids = state().subtitles.map(c => c.id)
    expect(new Set(edited.affectedSubtitleIds)).toEqual(new Set(ids))
    expect(state().historyPast).toHaveLength(2)
    expect(state().subtitleStyle).toMatchObject({ position: 'top', marginV: 99 })
    const saved = state().buildProjectData()
    expect(new Set((await succeeds({ type: 'undo' })).affectedSubtitleIds)).toEqual(new Set(ids))
    expect(state()).toMatchObject({ selectedSubtitleId: id, subtitleStyle: DEFAULT_SUBTITLE_STYLE, subtitles: [{ id, ...input }] })
    const before = takeSnapshot(state())
    const future = state().historyFuture
    expect(await run({ type: 'batch_edit', commands: [...commands, { type: 'update_subtitle', subtitleId: 'bad', text: '?' }] }))
      .toMatchObject({ ok: false, mutated: false, affectedSubtitleIds: [] })
    expect(takeSnapshot(state())).toEqual(before)
    expect(state().historyFuture).toBe(future)
    expect(new Set((await succeeds({ type: 'redo' })).affectedSubtitleIds)).toEqual(new Set(ids))
    state().reset()
    state().restoreProjectData(saved)
    expect(state()).toMatchObject({ subtitles: saved.subtitles, subtitleStyle: saved.subtitleStyle, selectedSubtitleId: null })
  })

  test('direct store actions record a single snapshot and ignore invalid or identical edits', async () => {
    const cue = state().addSubtitle({ ...input, id: 'stable' })!
    expect(state().historyPast).toHaveLength(1)
    expect(state().addSubtitle(cue)).toBeNull()
    expect(state().updateSubtitle(cue.id, { endTime: 0 })).toBe(false)
    expect(state().updateSubtitle(cue.id, { text: cue.text })).toBe(true)
    expect(state().replaceSubtitles([cue, cue])).toEqual([])
    state().setSubtitleStyle({ fontSize: 156 })
    expect(state().historyPast).toHaveLength(2)
    state().selectSubtitle(cue.id)
    await succeeds({ type: 'add_transition', leftClipId: 'v', rightClipId: 'next', transitionType: 'crossfade' })
    expect(state().selectedSubtitleId).toBeNull()
    state().selectSubtitle(cue.id)
    expect(state().selectedTransitionId).toBeNull()
    expect(state().deleteSubtitles([cue.id])).toEqual([cue.id])
    expect(state().selectedSubtitleId).toBeNull()
    state().undo()
    expect(state().selectedSubtitleId).toBe(cue.id)
  })
})

describe('agent queries and navigation', () => {
  test('returns detached JSON summaries, consistent media/timeline units and safe settings defaults', async () => {
    expect(DEFAULT_AGENT_SETTINGS).toMatchObject({
      mcpEnabled: false, mcpPort: 47921, readOnlyMode: false, allowedDirectories: [], assistant: { enabled: false }
    })
    await succeeds({ type: 'set_clip_operation', clipId: 'v', operation: 'speed', params: { rate: 2 } })
    const result = await succeeds({ type: 'get_project_state' })
    const summary = buildAgentProjectStateSummary(state())
    expect(result).toMatchObject({ mutated: false, affectedClipIds: [], data: summary })
    expect(summary).toMatchObject({ historyPastCount: 1, historyFutureCount: 0, canUndo: true, canRedo: false,
      projectDirty: true, projectFilePath: 'D:\\draft.zclip', timelineDuration: 8, currentTime: 1 })
    expect(summary.clips[0]).toMatchObject({ id: 'v', fileName: 'v.mp4', timelineEnd: 2, visibleDuration: 2,
      mediaDuration: 4, trimStart: 0, trimEnd: 4, speedRate: 2, linked: true, width: 640, height: 360, fps: 30 })
    expect(summary.clips[0].operationsSummary).toContainEqual({ type: 'speed', enabled: true, params: { rate: 2 } })
    summary.projectSettings.canvas.width = 16
    expect(state().projectSettings.canvas.width).toBe(1920)
    expect((await succeeds({ type: 'list_clips', track: 'audio' })).data).toEqual([summary.clips[1]])
    expect((await succeeds({ type: 'list_clips' })).data).toHaveLength(3)
    expect((await succeeds({ type: 'get_playhead' })).data).toEqual({ currentTime: 1, timelineDuration: 8 })
  })

  test('seeks, replaces and adds selection with linked expansion and no document changes', async () => {
    expect(await succeeds({ type: 'seek', time: 100 })).toMatchObject({ focusTime: 8, mutated: true })
    await succeeds({ type: 'select_clips', clipIds: ['next'] })
    await succeeds({ type: 'select_clips', clipIds: ['v', 'a'], mode: 'add' })
    expect(state().selectedClipIds).toEqual(['next', 'v', 'a'])
    await succeeds({ type: 'select_clips', clipIds: ['v', 'a'], mode: 'replace' })
    expect(state().selectedClipIds).toEqual(['v', 'a'])
    const before = state()
    expect((await run({ type: 'select_clips', clipIds: ['next', 'missing'] })).ok).toBe(false)
    expect(state()).toBe(before)
    await succeeds({ type: 'clear_selection' })
    expect(state().selectedClipIds).toEqual([])
    await succeeds({ type: 'select_all' })
    expect(state().selectedClipIds).toHaveLength(3)
    expect(state()).toMatchObject({ projectDirty: false, documentRevision: 0 })
  })
})

describe('ID-addressed timeline edits', () => {
  test('splits only the addressed linked pair, remaps the outgoing cut and fades, and leaves playhead alone', async () => {
    seed([clip('v', 0), clip('a', 0, 4, 'audio', 'v'), clip('next', 4), clip('overlay', 0, 4, 'video', 'overlay', 1)])
    await succeeds({ type: 'add_transition', leftClipId: 'v', rightClipId: 'next', transitionType: 'slideleft' })
    await succeeds({ type: 'add_audio_fade', clipId: 'a', kind: 'out', duration: 1 })
    await succeeds({ type: 'add_audio_fade', clipId: 'a', kind: 'in', duration: 1 })
    const result = await succeeds({ type: 'split_clip', clipId: 'v', time: 2.5 })
    const tails = state().clips.filter((item) => item.startTime === 2.5)
    expect(tails).toHaveLength(2)
    const [video, audio] = tails
    expect(video.groupId).toBe(audio.groupId)
    expect(video.groupId).not.toBe('v')
    expect(result.data).toMatchObject({ createdClipIds: [video.id, audio.id] })
    expect(new Set(result.affectedClipIds)).toEqual(new Set(['v', 'a', 'next', video.id, audio.id]))
    expect(result.focusTime).toBe(2.5)
    expect(state().currentTime).toBe(1)
    expect(state().getClipTrim(video.id)).toEqual({ trimStart: 2.5, trimEnd: 4 })
    expect(state().transitions[0].leftClipId).toBe(video.id)
    expect(state().audioFades).toMatchObject([
      { clipId: audio.id, kind: 'out', startOffset: 0.5, endOffset: 1.5 },
      { clipId: 'a', kind: 'in', startOffset: 0, endOffset: 1 }
    ])
    expect(isProjectData(state().buildProjectData())).toBe(true)
  })

  test('splits all spanning tracks in media time, retaining detached groups', async () => {
    seed([clip('v', 0), clip('a', 0, 4, 'audio', 'v'), clip('overlay', 0, 4, 'video', 'overlay', 1)])
    state().toggleGroupLink('v')
    await succeeds({ type: 'set_clip_operation', clipId: 'v', operation: 'speed', params: { rate: 2 } })
    await succeeds({ type: 'split_clip', time: 1.5 })
    expect(state().clips).toHaveLength(6)
    expect(state().getClipTrim('v').trimEnd).toBe(3)
    expect(state().getClipTrim('a').trimEnd).toBe(1.5)
    expect(state().linkedGroups[state().clips[1].groupId]).toBe(false)
    expect(state().clips[1].embeddedAudioEnabled).toBe(false)
  })

  test.each([-1, 0, 0.01, 3.99, 4, 100, NaN])('rejects split at %s without history or dirty state', async (time) => {
    const before = state()
    expect(await run({ type: 'split_clip', clipId: 'v', time })).toMatchObject({ ok: false, mutated: false, affectedClipIds: [] })
    expect(state()).toBe(before)
  })

  test('absolute and edge trims respect split bounds, linked media and timeline speed', async () => {
    await succeeds({ type: 'split_clip', clipId: 'v', time: 2 })
    await succeeds({ type: 'trim_clip', clipId: 'a', trimStart: 0.25, trimEnd: 500 })
    expect(state().getClipTrim('v')).toEqual({ trimStart: 0.25, trimEnd: 2 })
    await succeeds({ type: 'set_clip_operation', clipId: 'v', operation: 'speed', params: { rate: 2 } })
    const result = await succeeds({ type: 'trim_clip', clipId: 'v', edge: 'start', deltaSeconds: 0.25 })
    expect(new Set(result.affectedClipIds)).toEqual(new Set(['v', 'a']))
    expect(state().getClipTrim('a')).toEqual({ trimStart: 0.75, trimEnd: 2 })
    expect(state().clips.find((c) => c.id === 'a')?.startTime).toBe(0.25)
    await succeeds({ type: 'trim_clip', clipId: 'a', edge: 'end', deltaSeconds: -0.25 })
    expect(state().getClipTrim('v').trimEnd).toBe(1.5)
    expect((await run({ type: 'trim_clip', clipId: 'a', trimStart: 2, trimEnd: 1 })).ok).toBe(false)
    expect(isProjectData(state().buildProjectData())).toBe(true)
  })

  test('moves the addressed group independently of the UI multi-selection and reports collision moves', async () => {
    state().selectAllClips()
    const result = await succeeds({ type: 'move_clip', clipId: 'v', startTime: 2 })
    expect(new Set(result.affectedClipIds)).toEqual(new Set(['v', 'a', 'next']))
    expect(state().clips.map((item) => item.startTime)).toEqual([2, 2, 6])
    await succeeds({ type: 'move_clip', clipId: 'v', startTime: 1, trackIndex: 1 })
    expect(state().clips.map((item) => [item.startTime, item.trackIndex])).toEqual([[1, 1], [1, 0], [6, 0]])
    expect((await run({ type: 'move_clip', clipId: 'v', startTime: 0, trackIndex: 2 })).ok).toBe(false)
  })

  test('ripple deletes only newly empty time across tracks, then removes remaining gaps', async () => {
    seed([clip('v', 2), clip('a', 2, 4, 'audio', 'v'), clip('music', 3, 2, 'audio', 'music', 1), clip('end', 10)])
    state().selectClip('end')
    const result = await succeeds({ type: 'delete_clips', clipIds: ['v', 'v'], closeGap: true })
    expect(result.data).toEqual({ deletedClipIds: ['v', 'a'] })
    expect(new Set(result.affectedClipIds)).toEqual(new Set(['v', 'a', 'music', 'end']))
    expect(state().clips.map((item) => item.startTime)).toEqual([2, 8])
    expect(state().selectedClipId).toBe('end')
    await succeeds({ type: 'remove_gaps' })
    expect(state().clips.map((item) => item.startTime)).toEqual([0, 2])
    const past = state().historyPast
    expect((await succeeds({ type: 'remove_gaps' })).mutated).toBe(false)
    expect(state().historyPast).toBe(past)
  })
})

describe('clip effects and project settings', () => {
  test('bounds continuous store controls and retains their existing effect IDs', () => {
    const speed = op('v', 'speed').id
    expect(state().setClipOperationById('v', 'speed', { rate: 20 })).toBe(true)
    expect(op('v', 'speed')).toMatchObject({ id: speed, params: { rate: 16 } })
    expect(op('a', 'speed').params).toEqual({ rate: 16 })
    expect(state().setClipOperationById('v', 'volume', { percent: -5 })).toBe(true)
    expect(op('a', 'volume').params).toEqual({ percent: 0 })
    expect(state().setClipOperationById('v', 'transform', { rotation: 45 })).toBe(false)
    expect(state().historyPast).toHaveLength(2)
    expect(isProjectData(state().buildProjectData())).toBe(true)
  })

  test('routes audio, timing and visual operations to their actual owners and supports explicit toggles', async () => {
    const update = (operation: OperationType, params: Record<string, unknown>, enabled?: boolean) =>
      succeeds({ type: 'set_clip_operation', clipId: 'v', operation, params, enabled })
    expect((await update('volume', { percent: 250 })).affectedClipIds).toEqual(['a'])
    expect(op('a', 'volume')).toMatchObject({ enabled: true, params: { percent: 250 } })
    expect(op('v', 'volume').enabled).toBe(false)
    await update('pitch', { percent: 400 })
    expect(op('a', 'pitch').params).toEqual({ percent: 400 })
    const transform = { fit: 'cover', x: -42, y: 100, scale: 4, rotation: 270, opacity: 0, flipX: true, flipY: true }
    expect((await update('transform', transform)).affectedClipIds).toEqual(['v'])
    expect(op('v', 'transform').params).toEqual(transform)
    await update('fade', { fadeIn: 1 })
    expect(op('a', 'fade').params).toEqual({ fadeIn: 1, fadeOut: 0 })
    await update('speed', { rate: 2 })
    await update('speed', {}, false)
    for (const id of ['v', 'a']) expect(op(id, 'speed')).toMatchObject({ enabled: false, params: { rate: 2 } })
    await update('trim', { startTime: 0.5, endTime: 3 })
    expect(state().getClipTrim('a')).toEqual({ trimStart: 0.5, trimEnd: 3 })
    state().toggleGroupLink('v')
    useProjectStore.setState({ clips: state().clips.map((c) => c.id === 'v' ? { ...c, embeddedAudioEnabled: false } : c) })
    expect((await run({ type: 'set_clip_operation', clipId: 'v', operation: 'volume', params: { percent: 1 } })).ok).toBe(false)
  })

  test.each<[OperationType, Record<string, unknown>]>([
    ['speed', { rate: 0.09 }], ['speed', { rate: 16.1 }], ['volume', { percent: -1 }], ['volume', { percent: 1001 }],
    ['pitch', { percent: 24 }], ['pitch', { percent: 401 }], ['fade', { fadeIn: -1 }], ['fade', { fadeOut: 3601 }],
    ['transform', { scale: 4.1 }], ['transform', { opacity: 101 }], ['transform', { x: -2001 }], ['transform', { y: NaN }],
    ['transform', { rotation: '90' }], ['transform', { rotation: 45 }], ['transform', { flipX: 1 }], ['transform', { fit: 'crop' }],
    ['transform', { foo: true }], ['trim', { endTime: 5 }], ['speed', { rate: Infinity }]
  ])('rejects invalid %s parameters %j atomically', async (operation, params) => {
    const before = state()
    expect(await run({ type: 'set_clip_operation', clipId: 'v', operation, params })).toMatchObject({ ok: false, mutated: false })
    expect(state()).toBe(before)
  })

  test('adds, bounds, replaces and deletes transitions and audio fades by ID', async () => {
    const cut = { type: 'add_transition', leftClipId: 'v', rightClipId: 'next', transitionType: 'crossfade' } as const
    await succeeds({ ...cut, duration: 40 })
    const first = state().transitions[0]
    expect(first).toMatchObject({ startOffset: -4, endOffset: 4 })
    await succeeds({ ...cut, transitionType: 'wipeleft', duration: 0.5 })
    expect(state().transitions).toMatchObject([{ id: first.id, startOffset: -0.25, endOffset: 0.25 }])
    expect((await run({ ...cut, leftClipId: 'a' })).ok).toBe(false)
    expect((await succeeds({ type: 'delete_transition', transitionId: first.id })).affectedClipIds).toEqual(['v', 'next'])
    expect(state().transitions).toEqual([])
    await succeeds({ type: 'add_audio_fade', clipId: 'v', kind: 'in', duration: 80 })
    const fade = state().audioFades[0]
    expect(fade).toMatchObject({ clipId: 'a', startOffset: 0, endOffset: 4 })
    await succeeds({ type: 'add_audio_fade', clipId: 'a', kind: 'in', duration: 0.3 })
    expect(state().audioFades).toMatchObject([{ id: fade.id, endOffset: 0.3 }])
    expect((await succeeds({ type: 'delete_audio_fade', fadeId: fade.id })).affectedClipIds).toEqual(['a'])
    expect(state().audioFades).toEqual([])
  })

  test('merges partial canvas settings and rejects unpersistable values', async () => {
    await succeeds({ type: 'set_project_settings', canvas: { width: 1080, preset: 'square' }, frameRate: 60 })
    expect(state().projectSettings).toEqual({
      frameRate: 60, canvas: { width: 1080, height: 1080, preset: 'square', backgroundColor: '#000000' }
    })
    expect((await run({ type: 'set_project_settings', frameRate: 241 })).ok).toBe(false)
    expect((await run({ type: 'set_project_settings', canvas: { width: 15 } })).ok).toBe(false)
    expect(isProjectData(state().buildProjectData())).toBe(true)
  })
})

describe('command transactions', () => {
  test('a batch with no net change preserves dirty state, revision and redo history', async () => {
    await succeeds({ type: 'seek', time: 2 })
    await succeeds({ type: 'undo' })
    const before = state()
    const result = await succeeds({ type: 'batch_edit', commands: [
      { type: 'set_project_settings', frameRate: 60 }, { type: 'set_project_settings', frameRate: 30 }
    ] })
    expect(result).toMatchObject({ mutated: false, affectedClipIds: [] })
    expect(state().historyPast).toBe(before.historyPast)
    expect(state().historyFuture).toBe(before.historyFuture)
    expect(state().documentRevision).toBe(before.documentRevision)
    expect(state().projectDirty).toBe(before.projectDirty)
  })

  test('commits a batch once, with no intermediate history and complete undo/redo', async () => {
    const before = takeSnapshot(state())
    const past = state().historyPast
    const observed: number[] = []
    const unsubscribe = useProjectStore.subscribe((s) => observed.push(s.historyPast.length))
    const result = await succeeds({ type: 'batch_edit', description: 'Prepare cut', commands: [
      { type: 'set_clip_operation', clipId: 'v', operation: 'volume', params: { percent: 40 } },
      { type: 'add_transition', leftClipId: 'v', rightClipId: 'next', transitionType: 'crossfade' },
      { type: 'add_audio_fade', clipId: 'v', kind: 'in' },
      { type: 'split_clip', clipId: 'v', time: 2 },
      { type: 'seek', time: 3 }
    ] })
    unsubscribe()
    expect(observed.filter(Boolean)).toEqual([1])
    expect(result).toMatchObject({ mutated: true, summary: 'Prepare cut (5 steps)', focusTime: 3, canUndo: true })
    expect(new Set(result.affectedClipIds)).toEqual(new Set(state().clips.map((c) => c.id)))
    expect(state().historyPast).toEqual([...past, before])
    const after = takeSnapshot(state())
    expect((await succeeds({ type: 'undo' })).canUndo).toBe(false)
    expect(takeSnapshot(state())).toEqual(before)
    expect(state().historyFuture).toEqual([after])
    await succeeds({ type: 'redo' })
    expect(takeSnapshot(state())).toEqual(after)
    expect(state().historyFuture).toEqual([])
    expect(state().historyPast).toEqual([before])
  })

  test.each([false, true])('rolls back all state and preserves both existing history stacks (dirty=%s)', async (dirty) => {
    await succeeds({ type: 'set_clip_operation', clipId: 'a', operation: 'pitch', params: { percent: 200 } })
    await succeeds({ type: 'set_project_settings', frameRate: 60 })
    await succeeds({ type: 'undo' })
    useProjectStore.setState({ projectDirty: dirty, playing: true })
    const before = state()
    const snapshot = takeSnapshot(before)
    const title = document.title
    const result = await run({ type: 'batch_edit', commands: [
      { type: 'delete_clips', clipIds: ['v'], closeGap: true },
      { type: 'select_clips', clipIds: ['next'] },
      { type: 'seek', time: 2 },
      { type: 'set_project_settings', frameRate: 60 },
      { type: 'split_clip', clipId: 'a', time: 4 }
    ] })
    expect(result).toMatchObject({ ok: false, mutated: false, affectedClipIds: [], affectedSubtitleIds: [], canUndo: true })
    expect(result.error).toMatch(/Batch edit failed at step #5: .*all changes rolled back/)
    expect(takeSnapshot(state())).toEqual(snapshot)
    expect(state().historyPast).toBe(before.historyPast)
    expect(state().historyFuture).toBe(before.historyFuture)
    expect(state()).toMatchObject({ projectDirty: dirty, playing: true, documentRevision: before.documentRevision,
      sourceFile: before.sourceFile, operations: before.operations })
    expect(document.title).toBe(title)
    await succeeds({ type: 'redo' })
    expect(state().projectSettings.frameRate).toBe(60)
  })

  test('rolls back an exception after a store write and releases its transaction', async () => {
    const original = state()
    const throwing = vi.fn<typeof original.moveClip>((...args) => {
      original.moveClip(...args)
      throw new Error('Injected failure')
    })
    useProjectStore.setState({ moveClip: throwing })
    try {
      const result = await run({ type: 'move_clip', clipId: 'v', startTime: 5 })
      expect(result).toMatchObject({ ok: false, error: 'Injected failure', mutated: false, canUndo: false })
      expect(takeSnapshot(state())).toEqual(takeSnapshot(original))
      expect(state().projectDirty).toBe(false)
      await succeeds({ type: 'seek', time: 2 })
    } finally {
      useProjectStore.setState({ moveClip: original.moveClip })
    }
  })

  test('does not take over a UI transaction in progress', async () => {
    state().beginHistoryTransaction()
    state().moveClip('next', { startTime: 8 }, { recordHistory: false })
    const pending = takeSnapshot(state())
    expect((await run({ type: 'split_clip', time: 1 })).ok).toBe(false)
    expect(takeSnapshot(state())).toEqual(pending)
    state().commitHistoryTransaction()
    expect(state().historyPast).toHaveLength(1)
    state().undo()
    expect(state().clips[2].startTime).toBe(4)
  })

  test('enforces batch size and forbids nested, I/O, and history commands', async () => {
    const forbidden: EditorCommand[] = [{ type: 'save_project' }, { type: 'import_media', filePaths: ['movie.mp4'] },
      { type: 'undo' }, { type: 'redo' }, { type: 'batch_edit', commands: [{ type: 'select_all' }] }]
    for (const step of forbidden) {
      const result = await run({ type: 'batch_edit', commands: [{ type: 'seek', time: 4 }, step] })
      expect(result.error).toMatch(/step #2: Cannot batch/)
      expect(state().currentTime).toBe(1)
      expect(state().historyPast).toHaveLength(0)
    }
    for (const commands of [[], Array(201).fill({ type: 'get_playhead' }), null]) {
      expect((await run({ type: 'batch_edit', commands } as EditorCommand)).error).toMatch(/1 to 200/)
    }
    expect((await succeeds({ type: 'batch_edit', commands: Array(200).fill({ type: 'get_playhead' }) })).mutated).toBe(false)
    expect(state().historyPast).toHaveLength(0)
  })

  test('read-only mode allows the three queries and blocks every mutation before dispatch', async () => {
    const before = state()
    const mutations: EditorCommand[] = [
      { type: 'seek', time: 2 }, { type: 'select_clips', clipIds: ['v'] }, { type: 'select_all' }, { type: 'clear_selection' },
      { type: 'import_media', filePaths: ['clip.mp4'] }, { type: 'split_clip', time: 2 },
      { type: 'trim_clip', clipId: 'v', trimStart: 1 }, { type: 'move_clip', clipId: 'v', startTime: 2 },
      { type: 'delete_clips', clipIds: ['v'] }, { type: 'remove_gaps' },
      { type: 'set_clip_operation', clipId: 'v', operation: 'speed', params: { rate: 2 } },
      { type: 'add_transition', leftClipId: 'v', rightClipId: 'next', transitionType: 'crossfade' },
      { type: 'delete_transition', transitionId: 'unknown' }, { type: 'add_audio_fade', clipId: 'v', kind: 'in' },
      { type: 'delete_audio_fade', fadeId: 'unknown' }, { type: 'set_project_settings', frameRate: 60 },
      { type: 'undo' }, { type: 'redo' }, { type: 'save_project' }, { type: 'batch_edit', commands: [{ type: 'select_all' }] }
    ]
    for (const command of mutations) {
      expect(await run(command, { readOnly: true })).toMatchObject({
        ok: false, error: 'Read-only mode is enabled', mutated: false, canUndo: false
      })
    }
    for (const type of ['get_project_state', 'list_clips', 'get_playhead'] as const) {
      expect(await run({ type }, { readOnly: true })).toMatchObject({ ok: true, mutated: false })
    }
    expect(state()).toBe(before)
  })
})

describe('single I/O commands', () => {
  test('a pending media probe preserves edits made before the import commits', async () => {
    const info = clip('new', 0).mediaInfo
    let finishProbe!: (value: { success: boolean; data: typeof info }) => void
    const probe = new Promise<{ success: boolean; data: typeof info }>((resolve) => { finishProbe = resolve })
    Object.defineProperty(window, 'api', { configurable: true, value: {
      getMediaInfo: vi.fn(() => probe), preparePlayback: vi.fn(async () => ({ success: false }))
    } })
    const importing = run({ type: 'import_media', filePaths: [info.filePath] })
    await Promise.resolve()
    await succeeds({ type: 'move_clip', clipId: 'next', startTime: 10 })
    const edited = takeSnapshot(state())
    finishProbe({ success: true, data: info })
    expect(await importing).toMatchObject({ ok: true, focusTime: 14 })
    expect(state().historyPast).toHaveLength(2)
    await succeeds({ type: 'undo' })
    expect(takeSnapshot(state())).toEqual(edited)
  })

  test('imports atomically and reports precisely the created IDs', async () => {
    const info = clip('new', 0).mediaInfo
    Object.defineProperty(window, 'api', { configurable: true, value: {
      getMediaInfo: vi.fn(async (path: string) => path === info.filePath ? { success: true, data: info } : { success: false }),
      preparePlayback: vi.fn(async () => ({ success: false }))
    } })
    const before = takeSnapshot(state())
    const partial = await run({ type: 'import_media', filePaths: [info.filePath, 'missing.mp4'] })
    expect(partial).toMatchObject({ ok: false, mutated: false, affectedClipIds: [] })
    expect(takeSnapshot(state())).toEqual(before)
    const result = await succeeds({ type: 'import_media', filePaths: [info.filePath] })
    expect(result.affectedClipIds).toEqual(state().clips.slice(3).map((c) => c.id))
    expect(state().historyPast).toEqual([before])
    await succeeds({ type: 'undo' })
    expect(takeSnapshot(state())).toEqual(before)
  })

  test('saves through the normal persistence API without consuming an undo step', async () => {
    const saveProjectFile = vi.fn(async () => ({ success: true }))
    Object.defineProperty(window, 'api', { configurable: true, value: {
      saveProjectFile, clearAutosave: vi.fn(async () => ({ success: true })), getRecentProjects: vi.fn(async () => [])
    } })
    await succeeds({ type: 'set_project_settings', frameRate: 60 })
    const history = state().historyPast
    const result = await succeeds({ type: 'save_project' })
    expect(result.data).toEqual({ projectFilePath: 'D:\\draft.zclip' })
    expect(saveProjectFile).toHaveBeenCalledWith('D:\\draft.zclip', expect.objectContaining({ projectSettings: state().projectSettings }))
    expect(state().historyPast).toBe(history)
    expect(state().projectDirty).toBe(false)
  })
})
