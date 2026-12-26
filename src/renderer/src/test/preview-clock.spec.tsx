import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useVideoPlayer } from '@renderer/hooks/useVideoPlayer'
import { useProjectStore } from '@renderer/stores/project-store'
import { toMediaUrl } from '@renderer/lib/utils'
import type { TimelineClip, TimelineTransition } from '@shared/types'

const engine = vi.hoisted(() => ({
  resumeAudioContext: vi.fn(), syncAudioForTime: vi.fn(), stopAllAudio: vi.fn()
}))
vi.mock('@renderer/hooks/useAudioPlaybackEngine', () => ({ useAudioPlaybackEngine: () => engine }))

const frames = new Map<number, FrameRequestCallback>()
let nextId = 0
let now = 0
function tick(time: number) {
  expect(frames.size).toBe(1)
  const [id, callback] = Array.from(frames)[0]
  frames.delete(id)
  now = time
  act(() => callback(time))
}

function clip(id: string, startTime: number, duration: number, trackIndex = 0): TimelineClip {
  const filePath = 'D:/' + id
  return {
    id, groupId: id, filePath, startTime, duration, trackIndex, track: 'video',
    mediaInfo: { filePath, duration, width: 320, height: 180, fps: 20, videoCodec: 'h264',
      audioCodec: '', sampleRate: 0, fileSize: 1, hasVideo: true, hasAudio: false }
  }
}

function setup(clips: TimelineClip[], timelineDuration: number, transitions: TimelineTransition[] = []) {
  useProjectStore.setState({ clips, operationsByClip: {}, timelineDuration, transitions, playing: false, currentTime: 0 })
  const { result } = renderHook(() => useVideoPlayer())
  const videos = result.current.videoBufferRefs.map((ref, index) => {
    const initial = clips[index]
    const video = {
      src: initial && !initial.filePath.endsWith('.png') ? toMediaUrl(initial.filePath) : '',
      paused: true, currentTime: 0, readyState: 4, playbackRate: 1, muted: true,
      pause: vi.fn(() => { video.paused = true }),
      play: vi.fn(async () => { video.paused = false }),
      load: vi.fn(() => { video.readyState = 0 }),
      removeAttribute: vi.fn(() => { video.src = '' })
    }
    Object.assign(ref, { current: video })
    return video
  })
  return { result, videos }
}

describe('preview clock and decoder ownership', () => {
  beforeEach(() => {
    useProjectStore.getState().reset()
    frames.clear()
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frames.set(++nextId, fn); return nextId })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
    vi.spyOn(performance, 'now').mockImplementation(() => now)
  })
  afterEach(() => {
    cleanup()
    useProjectStore.getState().reset()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('uses the wall clock for still images and title-only tails without sending an image to a decoder', () => {
    const { result, videos } = setup([clip('poster.png', 0, 1)], 2)
    act(() => result.current.togglePlay())
    tick(100)
    tick(550)
    expect(useProjectStore.getState().currentTime).toBeCloseTo(0.45)
    act(() => result.current.onEnded(0))
    tick(1450)
    expect(useProjectStore.getState().currentTime).toBeCloseTo(1.35)
    expect(videos[0].play).not.toHaveBeenCalled()
    expect(videos[0].load).not.toHaveBeenCalled()
    tick(2200)
    tick(2220)
    expect(useProjectStore.getState().playing).toBe(false)
    expect(frames.size).toBe(0)
  })

  it('switches layers as the playhead crosses a newly inserted overlay, then ignores stale paused events', () => {
    const base = clip('base.mp4', 0, 4)
    const overlay = clip('overlay.mov', 2, 1, 1)
    overlay.mediaInfo.playbackPath = 'D:/overlay-proxy.mp4'
    const { result, videos: [video] } = setup([base], 4)
    act(() => result.current.togglePlay())
    act(() => useProjectStore.setState({ clips: [base, overlay] }))
    video.currentTime = 2.02
    tick(100)
    tick(120)
    expect(video.src).toBe(toMediaUrl('D:/overlay-proxy.mp4'))
    expect(result.current.videoBufferClipIds[result.current.activeVideoBuffer]).toBe(overlay.id)
    act(() => result.current.onEnded(0))
    expect(useProjectStore.getState().currentTime).toBeCloseTo(2.02)
    video.readyState = 4
    act(() => result.current.onLoadedMetadata(0))
    expect(video.currentTime).toBeCloseTo(0.02)
    expect(video.paused).toBe(false)
    act(() => result.current.togglePlay())
    act(() => useProjectStore.getState().setCurrentTime(3.25))
    expect(result.current.videoBufferClipIds[result.current.activeVideoBuffer]).toBe(base.id)
    expect(video.src).toBe(toMediaUrl(base.filePath))
    video.readyState = 4
    act(() => result.current.onLoadedMetadata(0))
    act(() => result.current.onEnded(0))
    expect(video.currentTime).toBeCloseTo(3.25)
    expect(useProjectStore.getState().currentTime).toBeCloseTo(3.25)
    expect(video.paused).toBe(true)
    expect(frames.size).toBe(0)
  })

  it('keeps transition media times when a paused seek also notifies the project store', () => {
    const left = clip('left.mp4', 0, 2)
    const right = clip('right.mp4', 2, 2)
    const { result, videos } = setup([left, right], 4, [{
      id: 'transition', type: 'crossfade', leftClipId: left.id, rightClipId: right.id,
      startOffset: -0.5, endOffset: 0.5
    }])
    act(() => result.current.seekTo(2))
    const buffers = result.current.transitionVideoBuffers!
    expect(videos[buffers.leftIndex].currentTime).toBeCloseTo(1.75)
    expect(videos[buffers.rightIndex].currentTime).toBeCloseTo(0.25)
    act(() => useProjectStore.getState().setCurrentTime(1.75))
    expect(videos[buffers.leftIndex].currentTime).toBeCloseTo(1.625)
    expect(videos[buffers.rightIndex].currentTime).toBeCloseTo(0.125)
    expect(result.current.activeVideoBuffer).toBe(buffers.leftIndex)
  })

  it('refreshes the active decoder when a proxy arrives for only one copy of a source', () => {
    const first = clip('original.mov', 0, 3)
    const second = { ...first, id: 'copy', startTime: 5 }
    const { result, videos: [video] } = setup([first, second], 8)
    act(() => result.current.togglePlay())
    video.currentTime = 1.25
    tick(100)
    const proxy = { ...first, mediaInfo: { ...first.mediaInfo, playbackPath: 'D:/new.mp4' } }
    act(() => useProjectStore.setState({ clips: [proxy, second] }))
    tick(120)
    expect(video.src).toBe(toMediaUrl('D:/new.mp4'))
    video.readyState = 4
    act(() => result.current.onLoadedMetadata(0))
    expect(video.currentTime).toBeCloseTo(1.25)
    expect(video.paused).toBe(false)
  })
})
