import React from 'react'
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useProjectStore } from '@renderer/stores/project-store'
import { createDefaultOperations } from '@renderer/stores/project-store-helpers'
import InspectorPanel from '@renderer/components/Layout/InspectorPanel'
import SubtitleControl from '@renderer/components/Controls/SubtitleControl'
import Timeline from '@renderer/components/Timeline/Timeline'
import VideoPreview from '@renderer/components/Preview/VideoPreview'
import type { TimelineClip } from '@shared/types'
import { getClipTimelineRange } from '@shared/timeline-utils'
import { activePrivacy } from '@shared/privacy'
import { isProjectData } from '@shared/project-validation'
import { serializeSrt, serializeVtt } from '@shared/subtitle-utils'

const state = useProjectStore.getState
const filePath = 'D:\\test.png'
const image: TimelineClip = {
  id: 'image', groupId: 'i', filePath, startTime: 0, trackIndex: 0, track: 'video', duration: 5,
  mediaInfo: { duration: 5, filePath, hasAudio: false, hasVideo: true, isImage: true, videoCodec: 'png',
    audioCodec: '', width: 1920, height: 1080, fps: 30, sampleRate: 0, fileSize: 256 }
}

beforeEach(() => {
  window.localStorage.clear()
  state().reset()
  state().restoreProjectData({ ...state().buildProjectData(), clips: [image], operationsByClip: { image: createDefaultOperations(5) } })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); state().reset() })

function Preview() {
  return <VideoPreview videoBufferRefs={[React.createRef(), React.createRef(), React.createRef()]} activeVideoBuffer={0}
    videoBufferClipIds={['image', null, null]} transitionVideoBuffers={null} onLoadedMetadata={vi.fn()} onEnded={vi.fn()}
    seekTo={vi.fn()} step={vi.fn()} togglePlay={vi.fn()} />
}

it('previews the original still and controls its duration and privacy mask', () => {
  render(<InspectorPanel />)
  const display = render(<Preview />)
  expect(display.container.querySelector('[data-preview-image]')?.getAttribute('src')).toMatch(/test.png$/)
  const duration = screen.getByRole('slider', { name: '图片时长' })
  fireEvent.change(duration, { target: { value: '8' } })
  expect(getClipTimelineRange(image, state().operationsByClip).visibleDuration).toBeCloseTo(8, 1)
  fireEvent.click(screen.getByRole('button', { name: '马赛克' }))
  expect(display.container.querySelector('[data-preview-mask]')?.getAttribute('data-preview-mask')).toBe('mosaic')
  fireEvent.click(screen.getByRole('button', { name: '全画面' }))
  fireEvent.click(screen.getByRole('button', { name: '模糊' }))
  expect(activePrivacy(state().operationsByClip.image)).toMatchObject({ mode: 'blur', x: 0, y: 0, width: 100, height: 100 })
  expect(isProjectData(state().buildProjectData())).toBe(true)
  act(() => state().undo())
  expect(activePrivacy(state().operationsByClip.image)?.mode).toBe('mosaic')
})

it('positions a title on its own track and keeps it out of speech subtitle files', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  state().addSubtitle({ text: 'Caption', startTime: 0, endTime: 3 })
  render(<SubtitleControl />)
  const display = render(<Preview />)
  render(<Timeline seekTo={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: '添加标题' }))
  expect(screen.getByText('S1')).toBeInTheDocument()
  expect(screen.getByText('T1')).toBeInTheDocument()
  expect(display.container.querySelector('[data-preview-title]')).toHaveTextContent('新标题')
  fireEvent.change(screen.getByRole('slider', { name: '标题水平位置' }), { target: { value: '30' } })
  expect(display.container.querySelector('[data-preview-title]')).toHaveStyle({ left: '30%' })
  const data = state().buildProjectData()
  expect(isProjectData(data)).toBe(true)
  for (const serializer of [serializeSrt, serializeVtt]) {
    expect(serializer(data.subtitles!)).toContain('Caption')
    expect(serializer(data.subtitles!)).not.toContain('新标题')
  }
})

it('applies clip crop and matching canvas in one step, persists and resets without changing source or timing', () => {
  render(<InspectorPanel />)
  const display = render(<Preview />)
  const open = () => fireEvent.click(screen.getByRole('button', { name: /^画面裁切/ }))
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const crop = () => state().operationsByClip.image.find(o => o.type === 'crop' && o.enabled)?.params
  const initial = state().buildProjectData()
  expect(crop()).toBeUndefined()
  open()
  click('9:16')
  expect(screen.getByLabelText('宽度')).toHaveValue(608)
  click('取消')
  expect(crop()).toBeUndefined()
  expect(state().historyPast).toHaveLength(0)
  open()
  click('1:1')
  click('匹配裁切')
  const input = screen.getByLabelText('宽度')
  fireEvent.change(input, { target: { value: '800' } })
  fireEvent.blur(input)
  expect(screen.getByLabelText('高度')).toHaveValue(800)
  fireEvent.keyDown(screen.getByRole('group', { name: '移动裁切框' }), { key: 'ArrowRight', shiftKey: true })
  click('应用裁切')
  expect(crop()).toEqual({ x: 430, y: 0, width: 800, height: 800 })
  expect(state().projectSettings.canvas).toMatchObject({ preset: 'custom', width: 800, height: 800 })
  expect(state().historyPast).toHaveLength(1)
  const edited = state().buildProjectData()
  expect(edited.clips).toEqual(initial.clips)
  expect(isProjectData(edited)).toBe(true)
  expect(display.container.querySelector('[data-preview-crop="image"] [data-preview-image]')).toHaveStyle({ width: '240%', left: '-53.75%' })
  act(() => state().undo())
  expect(crop()).toBeUndefined()
  expect(state().projectSettings).toEqual(initial.projectSettings)
  act(() => state().redo())
  expect(state().projectSettings.canvas.width).toBe(800)
  act(() => state().restoreProjectData(JSON.parse(JSON.stringify(edited))))
  expect(crop()).toEqual({ x: 430, y: 0, width: 800, height: 800 })
  open()
  click('重置裁切')
  click('应用裁切')
  expect(crop()).toBeUndefined()
  expect(state().projectSettings.canvas.width).toBe(800)
  expect(display.container.querySelector('[data-preview-crop]')).toBeNull()
  act(() => state().undo())
  expect(crop()).toMatchObject({ width: 800 })
})

it('drags the visual crop, keeps the project dimensions and discards a second draft with Escape', () => {
  vi.stubGlobal('PointerEvent', MouseEvent)
  render(<InspectorPanel />)
  const open = () => fireEvent.click(screen.getByRole('button', { name: /^画面裁切/ }))
  open()
  const frame = document.querySelector<HTMLElement>('[data-crop-frame]')!
  vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({ width: 960, height: 540 } as DOMRect)
  fireEvent.pointerDown(frame.querySelector('[data-crop-handle="nw"]')!, { clientX: 0, clientY: 0, button: 0 })
  fireEvent.pointerMove(frame, { clientX: 63, clientY: 41 })
  fireEvent.pointerUp(frame)
  expect(screen.getByLabelText('X')).toHaveValue(126)
  expect(screen.getByLabelText('Y')).toHaveValue(82)
  fireEvent.click(screen.getByRole('button', { name: '应用裁切' }))
  expect(state().operationsByClip.image.find(op => op.type === 'crop')?.params).toEqual({
    x: 126, y: 82, width: 1794, height: 998
  })
  expect(state().projectSettings.canvas.preset).toBe('source')
  open()
  fireEvent.click(screen.getByRole('button', { name: '4:3' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(state().historyPast).toHaveLength(1)
})

it('rejects out-of-frame crops, preserves split crops and refuses an invalid loaded document', () => {
  const params = { x: 11, y: 3, width: 1909, height: 1077 }
  expect(state().setClipOperationById('image', 'crop', { ...params, x: 12 })).toBe(false)
  expect(state().setClipOperationById('image', 'crop', params)).toBe(true)
  expect(state().setClipOperationById('image', 'crop', { width: 1.5 })).toBe(false)
  const data = state().buildProjectData()
  const op = data.operationsByClip.image.find(o => o.type === 'crop')!
  op.params = { ...params, y: 4 }
  expect(isProjectData(data)).toBe(false)
  state().setCurrentTime(2)
  state().splitClipAtPlayhead()
  expect(state().clips).toHaveLength(2)
  for (const clip of state().clips) {
    expect(state().operationsByClip[clip.id].find(o => o.type === 'crop')?.params).toEqual(params)
  }
  expect(isProjectData(state().buildProjectData())).toBe(true)
})
