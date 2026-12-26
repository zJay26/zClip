import React from 'react'
import { within, act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ExportDialog from '../components/Export/ExportDialog'
import { PreferencesProvider } from '../contexts/preferences'
import { useProjectStore } from '../stores/project-store'
import type { ExportProgress } from '../../../shared/types'

let progress: (value: ExportProgress) => void
let finish: (value: { success: boolean }) => void
const api = {
  setLanguage: vi.fn(async () => {}),
  showSaveDialog: vi.fn(async () => '/result.mp4'),
  startExport: vi.fn(() => new Promise<{ success: boolean }>((resolve) => { finish = resolve })),
  onExportProgress: (callback: typeof progress) => { progress = callback; return () => {} },
  onExportError: () => () => {}, onExportComplete: () => () => {}
}
beforeEach(() => {
  window.localStorage.clear()
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() })
  Object.defineProperty(window, 'api', { value: api, configurable: true })
  useProjectStore.getState().reset()
  useProjectStore.setState({ mediaInfo: { filePath: '/source.mp4', duration: 3, width: 640, height: 360,
    fps: 30, videoCodec: 'h264', audioCodec: '', sampleRate: 0, fileSize: 1, hasVideo: true, hasAudio: false },
    timelineDuration: 3 })
})
afterEach(() => { cleanup(); window.localStorage.clear(); useProjectStore.getState().reset(); vi.clearAllMocks() })

it('can export just an audio selection from a project containing video', async () => {
  const info = useProjectStore.getState().mediaInfo!
  const audioInfo = { ...info, filePath: '/sound.wav', audioCodec: 'pcm_s16le', hasAudio: true, hasVideo: false }
  useProjectStore.setState({ clips: [
    { id: 'picture', groupId: 'picture', track: 'video', trackIndex: 0, startTime: 0, duration: 3, filePath: info.filePath, mediaInfo: info },
    { id: 'sound', groupId: 'sound', track: 'audio', trackIndex: 0, startTime: 0, duration: 3, filePath: audioInfo.filePath, mediaInfo: audioInfo }
  ], selectedClipIds: ['sound'] })
  render(<PreferencesProvider><ExportDialog open onClose={() => {}} /></PreferencesProvider>)
  const selection = screen.getByRole('button', { name: /所选片段/ })
  fireEvent.click(selection)
  expect(selection).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: '开始导出' }))
  await waitFor(() => expect(api.startExport).toHaveBeenCalledWith(expect.objectContaining({
    clips: [expect.objectContaining({ id: 'sound' })], otherSourcePaths: [info.filePath],
    exportOptions: expect.objectContaining({ format: 'mp3' })
  })))
  await act(async () => { finish({ success: true }) })
})

it('exports the exact end of a range when the display rounds it up', async () => {
  useProjectStore.setState({ timelineDuration: 3.006 })
  render(<PreferencesProvider><ExportDialog open onClose={() => {}} /></PreferencesProvider>)
  fireEvent.click(within(screen.getByRole('group', { name: '导出范围' })).getByRole('button', { name: '自定义' }))
  expect(screen.getByRole('button', { name: '开始导出' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: '开始导出' }))
  await waitFor(() => expect(api.startExport).toHaveBeenCalledWith(expect.objectContaining({
    exportOptions: expect.objectContaining({ range: { startTime: 0, endTime: 3.006 } })
  })))
  await act(async () => { finish({ success: true }) })
})

it('passes the filter decode choice to the job and updates the visible encoder on a runtime fallback', async () => {
  render(<PreferencesProvider><ExportDialog open onClose={() => {}} /></PreferencesProvider>)
  fireEvent.change(screen.getByRole('combobox', { name: '视频硬件加速' }), { target: { value: 'prefer-hardware-decode' } })
  fireEvent.click(screen.getByRole('button', { name: '开始导出' }))
  await waitFor(() => expect(api.startExport).toHaveBeenCalledWith(expect.objectContaining({
    exportOptions: expect.objectContaining({ acceleration: 'prefer-hardware-decode' })
  })))
  const state = { percent: 0, currentTime: 0, speed: '', eta: '' }
  act(() => progress({ ...state, starting: true, pipeline: { decoder: 'cuda', pixelFilters: true, encoder: 'h264_nvenc' } }))
  expect(screen.getByText('h264_nvenc')).toBeInTheDocument()
  expect(screen.getByText(/视频解码.*CUDA.*画面滤镜.*CPU/)).toBeInTheDocument()
  act(() => progress({ ...state, pipeline: { decoder: 'software', encoder: 'libx264', pixelFilters: true, reason: 'encoder-retry' } }))
  expect(screen.getByText('libx264')).toBeInTheDocument()
  expect(screen.getByText(/已回退到软件编码/)).toBeInTheDocument()
  expect(screen.queryByText('h264_nvenc')).toBeNull()
  await act(async () => { finish({ success: true }) })
})

it('localizes custom presets, restores English, and only offers the GPU control for H.264', () => {
  const mount = () => render(<PreferencesProvider><ExportDialog open onClose={() => {}} /></PreferencesProvider>)
  const first = mount()
  fireEvent.click(within(screen.getByRole('group', { name: '质量' })).getByRole('button', { name: '自定义' }))
  expect(screen.getByRole('combobox', { name: /H.264 编码速度预设/ })).toHaveValue('medium')
  expect(screen.getByRole('option', { name: '较快' })).toHaveValue('faster')
  fireEvent.click(screen.getByRole('button', { name: /WebM/ }))
  expect(screen.queryByText('视频硬件加速')).toBeNull()
  expect(screen.getByText('VP9 编码速度等级')).toBeInTheDocument()
  first.unmount()
  window.localStorage.setItem('zclip.ui.preferences.v1', JSON.stringify({ language: 'en' }))
  mount()
  expect(screen.getByRole('combobox', { name: 'Video acceleration' })).toHaveValue('auto')
  fireEvent.click(within(screen.getByRole('group', { name: 'Quality' })).getByRole('button', { name: 'Custom' }))
  expect(screen.getByRole('option', { name: 'faster' })).toBeInTheDocument()
})
