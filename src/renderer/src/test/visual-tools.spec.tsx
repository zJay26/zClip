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
