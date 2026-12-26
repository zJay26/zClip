import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useProjectStore } from '../stores/project-store'
import type { MediaInfo, ProjectData } from '@shared/types'
import { isProjectData } from '@shared/project-validation'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

describe('project save lifecycle', () => {
  const api = {
    showProjectSaveDialog: vi.fn(), saveProjectFile: vi.fn(), saveAutosave: vi.fn(),
    clearAutosave: vi.fn(), getRecentProjects: vi.fn(), openProjectFile: vi.fn(),
    getMediaInfo: vi.fn(), preparePlayback: vi.fn(), openFile: vi.fn()
  }
  beforeEach(() => {
    useProjectStore.getState().reset()
    Object.values(api).forEach((mock) => mock.mockReset())
    api.showProjectSaveDialog.mockResolvedValue('D:\\edit.zclip')
    api.saveProjectFile.mockResolvedValue({ success: true })
    api.saveAutosave.mockResolvedValue({ success: true })
    api.clearAutosave.mockResolvedValue({ success: true })
    api.getRecentProjects.mockResolvedValue([])
    Object.defineProperty(window, 'api', { value: api, configurable: true })
  })
  afterEach(() => useProjectStore.getState().reset())

  const info: MediaInfo = { filePath: '/original.mp4', duration: 10, width: 640, height: 360, fps: 30,
    videoCodec: 'h264', audioCodec: '', hasAudio: false, hasVideo: true, sampleRate: 0, fileSize: 1 }

  test('a superseded open and an open interrupted by an edit preserve the latest document', async () => {
    const store = useProjectStore.getState
    const saved = store().buildProjectData()
    const read = deferred<{ success: boolean; data: ProjectData }>()
    api.openProjectFile.mockReturnValueOnce(read.promise).mockResolvedValueOnce({ success: true, data: saved })
    const old = store().openProjectFromPath('/old.zclip')
    expect(await store().openProjectFromPath('/new.zclip')).toBe(true)
    read.resolve({ success: true, data: saved })
    expect(await old).toBe(false)
    const next = deferred<{ success: boolean; data: ProjectData }>()
    api.openProjectFile.mockReturnValueOnce(next.promise)
    const opening = store().openProjectFromPath('/later.zclip')
    store().setProjectSettings({ frameRate: 24 })
    next.resolve({ success: true, data: saved })
    expect(await opening).toBe(false)
    expect(store()).toMatchObject({ projectFilePath: '/new.zclip', projectDirty: true, projectSettings: { frameRate: 24 } })
  })

  test('restores split bounds offline, and relink and undo keep the saved document valid', async () => {
    const store = useProjectStore.getState
    const saved = store().buildProjectData()
    saved.clips = [{ id: 'tail', groupId: 'pair', track: 'video', trackIndex: 0, startTime: 0, duration: 10,
      trimBoundStart: 5, trimBoundEnd: 10, filePath: info.filePath, mediaInfo: info }]
    saved.operationsByClip = {}
    api.getMediaInfo.mockResolvedValueOnce({ success: true, data: { ...info, duration: 4 } })
    await store().recoverAutosave(saved)
    expect(store().missingMediaPaths).toEqual([info.filePath])
    expect(store().clips[0].mediaInfo.duration).toBe(10)
    expect(isProjectData(store().buildProjectData())).toBe(true)
    const replacement = '/replacement.mp4'
    api.openFile.mockResolvedValueOnce(replacement)
    api.getMediaInfo.mockResolvedValueOnce({ success: true, data: { ...info, duration: 8, filePath: replacement } })
    api.preparePlayback.mockResolvedValueOnce({ success: true, data: { playbackPath: replacement, playbackIsProxy: false } })
    expect(await store().relinkMissingMedia()).toBe(true)
    expect(store().clips[0]).toMatchObject({ filePath: replacement, trimBoundStart: 5, trimBoundEnd: 8 })
    expect(store().missingMediaPaths).toEqual([])
    expect(isProjectData(store().buildProjectData())).toBe(true)
    store().undo()
    expect(store().clips[0].filePath).toBe(info.filePath)
    expect(store().missingMediaPaths).toEqual([info.filePath])
  })

  test('pending and queued imports do not add media to a replacement document', async () => {
    const store = useProjectStore.getState
    const probe = deferred<{ success: boolean; data: MediaInfo }>()
    api.getMediaInfo.mockReturnValueOnce(probe.promise)
    const importing = store().loadFiles([info.filePath])
    const queued = store().loadFiles(['/queued.mp4'])
    await vi.waitFor(() => expect(api.getMediaInfo).toHaveBeenCalledTimes(1))
    store().reset()
    probe.resolve({ success: true, data: info })
    await Promise.all([importing, queued])
    expect(store().clips).toEqual([])
    expect(store().projectDirty).toBe(false)
    expect(api.getMediaInfo).toHaveBeenCalledTimes(1)
    expect(api.preparePlayback).not.toHaveBeenCalled()
  })

  test('import retains intervening edits and reports a completely failed batch', async () => {
    const store = useProjectStore.getState
    const probe = deferred<{ success: boolean; data: MediaInfo }>()
    api.getMediaInfo.mockReturnValueOnce(probe.promise)
    api.preparePlayback.mockResolvedValue({ success: false })
    const importing = store().loadFiles([info.filePath])
    await vi.waitFor(() => expect(api.getMediaInfo).toHaveBeenCalledTimes(1))
    const existing = { id: 'existing', groupId: 'existing', track: 'video' as const, trackIndex: 0,
      startTime: 0, duration: 3, filePath: '/previous.mp4', mediaInfo: { ...info, filePath: '/previous.mp4', duration: 3 } }
    useProjectStore.setState({ clips: [existing] })
    probe.resolve({ success: true, data: info })
    await importing
    expect(store().clips.map((item) => item.startTime)).toEqual([0, 3])
    api.getMediaInfo.mockRejectedValueOnce(new Error('unreadable media'))
    await store().loadFiles(['/broken.mp4'])
    expect(store()).toMatchObject({ error: 'unreadable media', loading: false })
    expect(store().clips).toHaveLength(2)
  })

  test('refreshing the cache prepares each available source once without dirtying the project', async () => {
    const store = useProjectStore.getState
    const clip = { id: 'first', groupId: 'first', track: 'video' as const, trackIndex: 0,
      startTime: 0, duration: info.duration, filePath: info.filePath, mediaInfo: info }
    useProjectStore.setState({ clips: [clip, { ...clip, id: 'second' }], mediaInfo: info })
    api.preparePlayback.mockResolvedValue({ success: true, playbackPath: '/new-proxy.mp4', playbackIsProxy: true })
    const revision = store().mediaCacheRevision
    store().refreshMediaAfterCacheClear()
    await vi.waitFor(() => expect(store().clips[1].mediaInfo.playbackPath).toBe('/new-proxy.mp4'))
    expect(api.preparePlayback).toHaveBeenCalledTimes(1)
    expect(store()).toMatchObject({ projectDirty: false, documentRevision: 0, mediaCacheRevision: revision + 1 })
  })

  test('saves and autosaves an empty edited project', async () => {
    useProjectStore.getState().setProjectSettings({ frameRate: 60 })
    await useProjectStore.getState().autosaveNow()
    expect(api.saveAutosave).toHaveBeenCalledWith(expect.objectContaining({ clips: [], projectSettings: expect.objectContaining({ frameRate: 60 }) }))
    expect(await useProjectStore.getState().saveProject()).toBe(true)
    expect(useProjectStore.getState()).toMatchObject({ projectDirty: false, projectFilePath: 'D:\\edit.zclip', autosaveReady: false })
  })

  test('subtitle edits survive save, autosave, restore, undo and redo', async () => {
    const store = useProjectStore.getState
    useProjectStore.setState({ timelineDuration: 4 })
    const cue = { id: 'cue', startTime: 1, endTime: 3, text: '你好' }
    expect(store().addSubtitle(cue)).toEqual(cue)
    expect(store()).toMatchObject({ projectDirty: true, documentRevision: 1 })
    expect(store().addSubtitle({ ...cue })).toBeNull()
    const revised = { ...cue, startTime: 1.5, endTime: 2.5, text: '你好，世界' }
    expect(store().updateSubtitle(cue.id, revised)).toBe(true)
    store().deleteSubtitles([cue.id])
    store().undo()
    expect(store().subtitles).toEqual([revised])
    store().undo()
    expect(store().subtitles).toEqual([cue])
    store().redo()
    expect(store().subtitles).toEqual([revised])
    await store().autosaveNow()
    expect(await store().saveProject()).toBe(true)
    const saved = api.saveProjectFile.mock.calls[0][1]
    expect(saved.subtitles).toEqual([revised])
    expect(api.saveAutosave.mock.calls[0][0].subtitles).toEqual([revised])
    store().reset()
    store().restoreProjectData(saved)
    expect(store().subtitles).toEqual([revised])
    delete saved.subtitles
    store().restoreProjectData(saved)
    expect(store().subtitles).toEqual([])
  })

  test('repeated saves share one picker and capture edits made while the picker is open', async () => {
    const picker = deferred<string>()
    api.showProjectSaveDialog.mockReturnValue(picker.promise)
    const first = useProjectStore.getState().saveProject()
    const second = useProjectStore.getState().saveProject()
    await Promise.resolve()
    useProjectStore.getState().setProjectSettings({ frameRate: 24 })
    picker.resolve('D:\\picked.zclip')
    expect(await first).toBe(true)
    expect(await second).toBe(true)
    expect(api.showProjectSaveDialog).toHaveBeenCalledTimes(1)
    expect(api.saveProjectFile).toHaveBeenCalledTimes(1)
    expect(api.saveProjectFile.mock.calls[0][1].projectSettings.frameRate).toBe(24)
  })

  test('edits made during a disk write stay dirty and retain recovery data', async () => {
    const write = deferred<{ success: boolean }>()
    api.saveProjectFile.mockReturnValue(write.promise)
    useProjectStore.setState({ projectFilePath: 'D:\\edit.zclip' })
    const save = useProjectStore.getState().saveProject()
    await Promise.resolve()
    useProjectStore.getState().setProjectSettings({ frameRate: 48 })
    write.resolve({ success: true })
    expect(await save).toBe(true)
    expect(useProjectStore.getState().projectDirty).toBe(true)
    expect(api.clearAutosave).not.toHaveBeenCalled()
  })

  test('finishing an old save cannot mark a new project saved or attach its path', async () => {
    const write = deferred<{ success: boolean }>()
    api.saveProjectFile.mockReturnValue(write.promise)
    useProjectStore.setState({ projectFilePath: 'D:\\old.zclip' })
    const save = useProjectStore.getState().saveProject()
    await Promise.resolve()
    const replacement = useProjectStore.getState().buildProjectData()
    useProjectStore.getState().restoreProjectData(replacement, 'D:\\new.zclip')
    useProjectStore.getState().setProjectSettings({ frameRate: 24 })
    write.resolve({ success: true })
    expect(await save).toBe(false)
    expect(useProjectStore.getState()).toMatchObject({ projectFilePath: 'D:\\new.zclip', projectDirty: true })
    expect(api.clearAutosave).not.toHaveBeenCalled()
  })

  test('a picker completed after reset does not write a stale document', async () => {
    const picker = deferred<string>()
    api.showProjectSaveDialog.mockReturnValue(picker.promise)
    const save = useProjectStore.getState().saveProject()
    await Promise.resolve()
    useProjectStore.getState().reset()
    picker.resolve('D:\\old.zclip')
    expect(await save).toBe(false)
    expect(api.saveProjectFile).not.toHaveBeenCalled()
  })

  test('a timed-out save cannot write after the picker returns', async () => {
    const picker = deferred<string>()
    api.showProjectSaveDialog.mockReturnValue(picker.promise)
    const controller = new AbortController()
    useProjectStore.getState().setProjectSettings({ frameRate: 24 })
    const save = useProjectStore.getState().saveProject({ signal: controller.signal })
    await Promise.resolve()
    controller.abort()
    picker.resolve('D:/cancelled.zclip')
    expect(await save).toBe(false)
    expect(api.saveProjectFile).not.toHaveBeenCalled()
    expect(useProjectStore.getState().projectDirty).toBe(true)
    expect(await useProjectStore.getState().saveProject({ signal: controller.signal })).toBe(false)
    expect(api.showProjectSaveDialog).toHaveBeenCalledTimes(1)
  })

  test('cancellation does not discard a coalesced manual save', async () => {
    const picker = deferred<string>()
    api.showProjectSaveDialog.mockReturnValue(picker.promise)
    const controller = new AbortController()
    const agent = useProjectStore.getState().saveProject({ signal: controller.signal })
    const manual = useProjectStore.getState().saveProject()
    await Promise.resolve()
    controller.abort()
    picker.resolve('D:/manual.zclip')
    expect(await agent).toBe(false)
    expect(await manual).toBe(true)
    expect(api.showProjectSaveDialog).toHaveBeenCalledTimes(1)
    expect(api.saveProjectFile).toHaveBeenCalledTimes(1)
    expect(useProjectStore.getState().projectFilePath).toBe('D:/manual.zclip')
  })

  test('write failure keeps dirty state and allows retry', async () => {
    useProjectStore.getState().setProjectSettings({ frameRate: 24 })
    api.saveProjectFile.mockRejectedValueOnce(new Error('disk full'))
    expect(await useProjectStore.getState().saveProject()).toBe(false)
    expect(useProjectStore.getState().projectDirty).toBe(true)
    expect(await useProjectStore.getState().saveProject()).toBe(true)
  })
})
