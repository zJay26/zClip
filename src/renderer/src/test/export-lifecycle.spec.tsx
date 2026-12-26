import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useExport } from '../hooks/useExport'
import ExportDialog from '../components/Export/ExportDialog'
import { useProjectStore } from '../stores/project-store'

describe('export lifecycle', () => {
  const api = { showSaveDialog: vi.fn(), startExport: vi.fn(), cancelExport: vi.fn(),
    exportBatch: vi.fn(), onBatchItem: vi.fn(),
    onExportComplete: vi.fn(), onExportError: vi.fn(), onExportProgress: vi.fn() }
  let complete: (path: string) => void
  let error: (message: string) => void
  let finish: (result: { success: boolean; error?: string }) => void
  beforeEach(() => {
    vi.useFakeTimers()
    useProjectStore.getState().reset()
    Object.values(api).forEach((mock) => mock.mockReset())
    api.showSaveDialog.mockResolvedValue('D:\\output.mp4')
    api.startExport.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    api.onExportComplete.mockImplementation((callback) => { complete = callback; return () => {} })
    api.onExportError.mockImplementation((callback) => { error = callback; return () => {} })
    api.onExportProgress.mockReturnValue(() => {})
    Object.defineProperty(window, 'api', { value: api, configurable: true })
    useProjectStore.setState({ mediaInfo: {
      filePath: 'D:\\input.mp4', duration: 4, width: 640, height: 360, fps: 30, videoCodec: 'h264',
      audioCodec: '', hasVideo: true, hasAudio: false, sampleRate: 0, fileSize: 1
    }, timelineDuration: 4 })
  })
  afterEach(() => {
    cleanup()
    useProjectStore.getState().reset()
    vi.useRealTimers()
  })

  test('offers subtitle modes for a populated track and switches soft back to burn-in for animations', () => {
    render(<ExportDialog open onClose={() => {}} />)
    expect(screen.queryByRole('group', { name: '字幕' })).toBeNull()
    act(() => { useProjectStore.getState().addSubtitle({ startTime: 0, endTime: 1, text: '早' }) })
    const soft = screen.getByRole('button', { name: '软字幕轨' })
    const burn = screen.getByRole('button', { name: '烧录画面' })
    expect(burn).toHaveAttribute('aria-pressed', 'true')
    for (const name of [/^GIF/, /^WebP/]) {
      fireEvent.click(screen.getByRole('button', { name: /^MP4/ }))
      fireEvent.click(soft)
      expect(soft).toHaveAttribute('aria-pressed', 'true')
      fireEvent.click(screen.getByRole('button', { name }))
      expect(soft).toBeDisabled()
      expect(burn).toHaveAttribute('aria-pressed', 'true')
    }
    act(() => {
      const info = useProjectStore.getState().mediaInfo!
      useProjectStore.setState({ mediaInfo: { ...info, hasVideo: false, hasAudio: true } })
    })
    expect(screen.queryByRole('group', { name: '字幕' })).toBeNull()
  })

  test('shifts selected clip subtitles with their video, forwarding style and export mode to IPC', async () => {
    const state = useProjectStore.getState()
    const mediaInfo = state.mediaInfo!
    useProjectStore.setState({ clips: [{ id: 'selected', groupId: 'g', track: 'video', trackIndex: 0,
      startTime: 5, duration: 4, mediaInfo, filePath: mediaInfo.filePath }], selectedClipIds: ['selected'] })
    state.addSubtitle({ id: 'included', startTime: 4, endTime: 6, text: 'Global' })
    state.addSubtitle({ id: 'excluded', startTime: 6, endTime: 7, text: 'Other clip', clipId: 'other' })
    api.startExport.mockResolvedValue({ success: true })
    const { result } = renderHook(() => useExport())
    await act(async () => {
      expect(await result.current.startExport('original', 'high', 'mp4', 'infinite', { mode: 'selection' }, undefined, 'soft')).toBe(true)
    })
    expect(api.startExport.mock.calls[0][0]).toMatchObject({ clips: [{ startTime: 0 }],
      subtitles: [{ id: 'included', startTime: 0, endTime: 1 }], subtitleStyle: state.subtitleStyle, exportOptions: { subtitleMode: 'soft' } })
  })

  test('batch progress, partial output, queue cancellation and a subsequent retry remain independent', async () => {
    const ranges = [{startTime:0,endTime:1},{startTime:1,endTime:2}]
    const files = [{outputPath:'001.mp4',bytes:123}]
    let resolve!: (value: unknown) => void
    api.exportBatch.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    const onComplete = vi.fn()
    const { result } = renderHook(() => useExport({onComplete}))
    const start = () => result.current.startExport('720p','high','mp4','infinite',{mode:'batch',ranges},undefined,'burn_in',10)
    let running!: Promise<boolean>
    act(() => { running = start() })
    expect(api.showSaveDialog).not.toHaveBeenCalled()
    expect(api.exportBatch.mock.calls[0][0]).toMatchObject({ranges,settings:{resolution:'720p',targetSizeMB:10}})
    act(() => {
      api.onBatchItem.mock.calls[0][0](1)
      api.onExportProgress.mock.calls[0][0]({percent:50})
    })
    expect(result.current.exportProgress?.percent).toBe(75)
    expect(result.current.batchNumber).toBe(2)
    act(() => result.current.cancelExport())
    expect(api.cancelExport).toHaveBeenCalledOnce()
    await act(async () => {
      resolve({canceled:true, files})
      expect(await running).toBe(false)
    })
    expect(result.current.batchResult?.files).toEqual(files)
    expect(result.current.exporting).toBe(false)
    api.exportBatch.mockResolvedValueOnce({canceled:false, files:[...files,{outputPath:'002.mp4',error:'failed'}]})
    await act(async () => { expect(await start()).toBe(false) })
    expect(onComplete).not.toHaveBeenCalled()
    expect(result.current.batchResult?.files[1].error).toBe('failed')
    api.exportBatch.mockResolvedValueOnce({canceled:false, files:[...files,{outputPath:'002.mp4',bytes:234}]})
    await act(async () => { expect(await start()).toBe(true) })
    expect(onComplete).toHaveBeenCalledOnce()
  })

  test('selection export clips and rebases project subtitles to the first selected clip', async () => {
    const mediaInfo = useProjectStore.getState().mediaInfo!
    const clip = { id: 'selected', groupId: 'g', filePath: mediaInfo.filePath, mediaInfo,
      startTime: 2, duration: 4, track: 'video' as const, trackIndex: 0 }
    const cue = { id: 'boundary', startTime: 1, endTime: 3.5, text: '保留' }
    useProjectStore.setState({ clips: [clip], selectedClipIds: [clip.id], timelineDuration: 6,
      subtitles: [{ ...cue, id: 'before', startTime: 0, endTime: 1 }, cue,
        { ...cue, id: 'last', startTime: 5, endTime: 7 }] })
    api.startExport.mockResolvedValueOnce({ success: true })
    const { result } = renderHook(() => useExport())
    await act(async () => { await result.current.startExport('original', 'high', 'mp4', 'infinite', { mode: 'selection' }) })
    expect(api.startExport.mock.calls[0][0].subtitles).toEqual([
      { ...cue, startTime: 0, endTime: 1.5 }, { ...cue, id: 'last', startTime: 3, endTime: 4 }
    ])
  })

  test('picker exceptions reset busy state and permit retry', async () => {
    api.showSaveDialog.mockRejectedValueOnce(new Error('picker failed'))
    const { result } = renderHook(() => useExport())
    await act(async () => { expect(await result.current.startExport('original', 'high', 'mp4')).toBe(false) })
    expect(result.current.exporting).toBe(false)
    expect(useProjectStore.getState().toast?.message).toContain('picker failed')
    api.showSaveDialog.mockResolvedValue(null)
    await act(async () => { expect(await result.current.startExport('original', 'high', 'mp4')).toBe(false) })
    expect(api.showSaveDialog).toHaveBeenCalledTimes(2)
  })

  test('IPC rejection resets busy state without an unhandled promise', async () => {
    api.startExport.mockRejectedValueOnce(new Error('channel closed'))
    const { result } = renderHook(() => useExport())
    await act(async () => { expect(await result.current.startExport('original', 'high', 'mp4')).toBe(false) })
    expect(result.current.exporting).toBe(false)
    expect(useProjectStore.getState().toast?.message).toContain('channel closed')
  })

  test('duplicate requests are ignored while a native export is active', async () => {
    const { result } = renderHook(() => useExport())
    let job!: Promise<boolean>
    await act(async () => { job = result.current.startExport('original', 'high', 'mp4') })
    await act(async () => { expect(await result.current.startExport('original', 'high', 'mp4')).toBe(false) })
    expect(api.showSaveDialog).toHaveBeenCalledTimes(1)
    await act(async () => { finish({ success: true }); await job })
  })

  test('cancel keeps the lock through native cleanup and suppresses late errors and completion', async () => {
    const onComplete = vi.fn()
    const { result } = renderHook(() => useExport({ onComplete }))
    let job!: Promise<boolean>
    await act(async () => { job = result.current.startExport('original', 'high', 'mp4') })
    act(() => result.current.cancelExport())
    expect(result.current.exporting).toBe(true)
    act(() => { error('canceled process'); complete('D:\\output.mp4') })
    expect(useProjectStore.getState().toast?.type).toBe('info')
    await act(async () => { finish({ success: true }); expect(await job).toBe(false) })
    act(() => vi.advanceTimersByTime(1000))
    expect(onComplete).not.toHaveBeenCalled()
    expect(result.current.exporting).toBe(false)
    expect(api.cancelExport).toHaveBeenCalledTimes(1)
  })

  test('successful completion shows 100% and closes only after native completion', async () => {
    const onComplete = vi.fn()
    const { result } = renderHook(() => useExport({ onComplete }))
    let job!: Promise<boolean>
    await act(async () => { job = result.current.startExport('original', 'high', 'mp4') })
    act(() => complete('D:\\output.mp4'))
    expect(result.current.exporting).toBe(true)
    await act(async () => { finish({ success: true }); expect(await job).toBe(true) })
    expect(result.current.exportProgress?.percent).toBe(100)
    act(() => vi.advanceTimersByTime(600))
    expect(onComplete).toHaveBeenCalledTimes(1)
  })

  test('ignores events from merge jobs when this hook has no active export', () => {
    const { result } = renderHook(() => useExport())
    act(() => { error('other job'); complete('D:\\merge.mp4') })
    expect(useProjectStore.getState().toast).toBeNull()
    expect(result.current.exportProgress).toBeNull()
  })

  test.each([[NaN, 2], [0, Infinity], [-1, 2], [0, 5], [3, 2]])('rejects invalid range %s..%s before opening a picker', async (startTime, endTime) => {
    const { result } = renderHook(() => useExport())
    await act(async () => {
      expect(await result.current.startExport('original', 'high', 'mp4', 'infinite', { mode: 'range', startTime, endTime })).toBe(false)
    })
    expect(api.showSaveDialog).not.toHaveBeenCalled()
  })
})
