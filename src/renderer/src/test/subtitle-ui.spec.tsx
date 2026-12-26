import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TimelineClip } from '@shared/types'
import VideoPreview from '@renderer/components/Preview/VideoPreview'
import SubtitleControl from '@renderer/components/Controls/SubtitleControl'
import InspectorPanel from '@renderer/components/Layout/InspectorPanel'
import TimelineSubtitleBlock from '@renderer/components/Timeline/TimelineSubtitleBlock'
import Timeline from '@renderer/components/Timeline/Timeline'
import { useProjectStore } from '@renderer/stores/project-store'

const project = useProjectStore.getState
const clip: TimelineClip = { id: 'video', groupId: 'v', track: 'video', trackIndex: 0, filePath: 'movie.mp4', startTime: 3,
  duration: 10, mediaInfo: { filePath: 'movie.mp4', duration: 10, width: 1920, height: 1080, fps: 25, videoCodec: 'h264',
    audioCodec: 'aac', sampleRate: 48000, fileSize: 1, hasVideo: true, hasAudio: true } }
beforeEach(() => {
  window.localStorage.clear()
  project().reset()
  useProjectStore.setState({ clips: [clip], timelineDuration: 13, currentTime: 4 })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); project().reset() })

it('renders overlapping active subtitles inside the canvas at inclusive start and exclusive end', () => {
  project().addSubtitle({ text: 'First line', startTime: 4, endTime: 5 })
  project().addSubtitle({ text: 'Second line', startTime: 4.5, endTime: 6 })
  project().setSubtitleStyle({ position: 'top', fontColor: '#112233', marginV: 24 })
  render(<VideoPreview videoBufferRefs={[React.createRef(), React.createRef(), React.createRef()]} activeVideoBuffer={0}
    videoBufferClipIds={['video', null, null]} transitionVideoBuffers={null} onLoadedMetadata={vi.fn()} onEnded={vi.fn()}
    seekTo={vi.fn()} step={vi.fn()} togglePlay={vi.fn()} />)
  const first = screen.getByText('First line')
  expect(first.closest('[data-preview-timeline-time]')).toBeInTheDocument()
  expect(first.closest('.pointer-events-none.select-none')).toBeInTheDocument()
  expect(first.parentElement).toHaveStyle({ color: '#112233', justifyContent: 'flex-start' })
  expect(first.parentElement!.style.fontSize).toContain('cqh')
  act(() => project().setCurrentTime(4.5))
  expect(screen.getByText('Second line')).toBeVisible()
  act(() => project().setCurrentTime(5))
  expect(screen.queryByText('First line')).toBeNull()
  act(() => project().setCurrentTime(6))
  expect(screen.queryByText('Second line')).toBeNull()
})

it('switches inspector tabs on selection and adds, edits, searches, seeks, imports, exports and deletes cues', async () => {
  const original = project().addSubtitle({ text: 'Original', startTime: 1, endTime: 2 })!
  const api = {
    importSubtitleFile: vi.fn().mockResolvedValue({ format: 'srt', content: '1\n00:00:06,000 --> 00:00:07,500\nImported\n' }),
    exportSubtitleFile: vi.fn().mockResolvedValue('captions.srt')
  }
  vi.stubGlobal('api', api)
  const seekTo = vi.fn(project().setCurrentTime)
  render(<InspectorPanel seekTo={seekTo} />)
  expect(screen.getAllByRole('tab')).toHaveLength(4)
  act(() => project().selectSubtitle(original.id))
  expect(screen.getByRole('tab', { name: '字幕' })).toHaveAttribute('aria-selected', 'true')
  fireEvent.click(screen.getByRole('button', { name: '新增' }))
  expect(project().subtitles[1]).toMatchObject({ startTime: 4, endTime: 6, text: '新字幕' })
  const editor = screen.getByRole('textbox', { name: '字幕文本' })
  fireEvent.change(editor, { target: { value: 'Edited' } })
  fireEvent.blur(editor)
  const end = screen.getByRole('spinbutton', { name: '结束（秒）' })
  fireEvent.change(end, { target: { value: '6.5' } })
  fireEvent.blur(end)
  expect(project().subtitles[1]).toMatchObject({ endTime: 6.5, text: 'Edited' })
  fireEvent.click(screen.getByRole('button', { name: '导入 SRT' }))
  expect(await screen.findByRole('button', { name: /Imported/ })).toBeVisible()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'import' } })
  expect(screen.queryByRole('button', { name: /Edited/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Imported/ }))
  expect(seekTo).toHaveBeenCalledWith(6)
  expect(project().currentTime).toBe(6)
  fireEvent.click(screen.getByRole('button', { name: '导出 SRT' }))
  await waitFor(() => expect(api.exportSubtitleFile).toHaveBeenCalledWith('subtitles.srt', expect.stringContaining('00:00:07,500\nImported')))
  fireEvent.click(screen.getByRole('button', { name: '删除字幕' }))
  expect(project().selectedSubtitleId).toBeNull()
  expect(project().subtitles.map(c => c.text)).toEqual(['Original', 'Edited'])
})

it('explains engine setup and appends transcribed segments as one undoable edit using the latest clip position', async () => {
  const transcribeMedia = vi.fn().mockImplementation(async () => {
    useProjectStore.setState({ clips: [{ ...clip, startTime: 5 }] })
    return { segments: [{ start: 1, end: 2, text: 'One' }, { start: 2, end: 4, text: 'Two' }] }
  })
  vi.stubGlobal('api', { detectTranscriptionEngines: vi.fn().mockResolvedValueOnce({ ready: false }).mockResolvedValue({ ready: true }), transcribeMedia })
  const openAiSettings = vi.fn()
  render(<SubtitleControl onOpenAiSettings={openAiSettings} />)
  fireEvent.click(screen.getByRole('button', { name: '本地转录' }))
  fireEvent.click(await screen.findByRole('button', { name: '配置本地转录引擎' }))
  expect(openAiSettings).toHaveBeenCalledOnce()
  expect(transcribeMedia).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '本地转录' }))
  await waitFor(() => expect(project().subtitles).toHaveLength(2))
  expect(project().subtitles).toMatchObject([{ clipId: clip.id, startTime: 6, endTime: 7 }, { startTime: 7, endTime: 9 }])
  act(() => project().undo())
  expect(project().subtitles).toEqual([])
})

it('reserves a 28px S1 lane only while cues exist', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  render(<Timeline seekTo={vi.fn()} />)
  expect(screen.queryByText('S1')).toBeNull()
  act(() => { project().addSubtitle({ id: 's', text: 'Timeline cue', startTime: 4, endTime: 5 }) })
  expect(screen.getByText('S1')).toHaveStyle({ height: '28px' })
  const cue = screen.getByRole('button', { name: 'Timeline cue' })
  expect(cue.parentElement).toHaveStyle({ height: '28px' })
  fireEvent.click(cue)
  expect(project().selectedSubtitleId).toBe('s')
  act(() => { project().deleteSubtitles(['s']) })
  expect(screen.queryByText('S1')).toBeNull()
})

it('moves and resizes a timestamped subtitle, with one undo for each drag', () => {
  const original = project().addSubtitle({ startTime: 2, endTime: 4, text: 'Word', words: [{ text: 'Word', startTime: 2.1, endTime: 3.8 }] })!
  function Lane() {
    const cue = useProjectStore(s => s.subtitles[0])
    const selected = useProjectStore(s => s.selectedSubtitleId === cue.id)
    return <TimelineSubtitleBlock cue={cue} selected={selected} pixelsPerSecond={100} />
  }
  render(<Lane />)
  const block = screen.getByRole('button', { name: 'Word' })
  const initialHistory = project().historyPast.length
  function drag(target: Element, dx: number) {
    fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: 100 })
    fireEvent.pointerMove(block, { pointerId: 1, clientX: 100 + dx / 2 })
    fireEvent.pointerMove(block, { pointerId: 1, clientX: 100 + dx })
    fireEvent.pointerUp(block, { pointerId: 1, clientX: 100 + dx })
  }
  drag(block, 100)
  expect(block).toHaveAttribute('aria-pressed', 'true')
  expect(project().subtitles[0]).toMatchObject({ startTime: 3, endTime: 5, words: [{ startTime: 3.1, endTime: 4.8 }] })
  drag(block.querySelector('[data-edge="left"]')!, 50)
  drag(block.querySelector('[data-edge="right"]')!, -50)
  expect(project().subtitles[0]).toMatchObject({ startTime: 3.5, endTime: 4.5, words: [{ startTime: 3.5, endTime: 4.5 }] })
  expect(project().historyPast).toHaveLength(initialHistory + 3)
  act(() => { project().undo(); project().undo(); project().undo() })
  expect(project().subtitles[0]).toEqual(original)
})
