// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { MediaOperation, TimelineClip, TimelineTransition } from './types'
import { getTimelineIndex } from './timeline-index'
import { getTimelineDuration } from './timeline-utils'
import { sliceTimelineForRange, videoSpan } from './timeline-render-plan'
import { getTransitionCutIndex } from './transition-utils'

function video(id: string, startTime: number, duration = 2, trackIndex = 0): TimelineClip {
  const filePath = id + '.mp4'
  return {
    id, groupId: id, filePath, track: 'video', trackIndex, startTime, duration,
    mediaInfo: { filePath, duration, width: 320, height: 180, fps: 30, fileSize: 1, hasVideo: true,
      hasAudio: false, videoCodec: 'h264', audioCodec: '', sampleRate: 0 }
  }
}
const crossfade = (leftClipId: string, rightClipId: string): TimelineTransition => ({
  id: leftClipId + '-' + rightClipId, type: 'crossfade', leftClipId, rightClipId, startOffset: -0.5, endOffset: 0.5
})

describe('indexed timeline', () => {
  it('reuses cut and effect tables for thousands of edits, invalidating only when the document changes', () => {
    const clips = Array.from({ length: 5000 }, (_, i) => video(String(i), i * 2, 2, 1))
    clips.push(video('background', 0, 10000))
    const effects = Array.from({ length: 1000 }, (_, i) => crossfade(String(i * 5), String(i * 5 + 1)))
    const ops = {}
    const index = getTimelineIndex(clips, ops, effects)
    expect(getTimelineIndex(clips, ops, effects)).toBe(index)
    expect(getTransitionCutIndex(clips, ops).cuts.length).toBe(4999)
    expect(index.timings).toHaveLength(1000)
    for (let i = 0; i < 1000; i++) {
      const time = i * 10 + 2
      expect(index.activeTransition(time)?.transition.id).toBe(effects[i].id)
      expect(index.activeClip(time)?.id).toBe(String(i * 5 + 1))
      expect(index.activeTransition(time + 0.5)).toBeNull()
      expect(index.upcomingCut(time + 1)?.boundary).toBe(time + 2)
    }
    expect(getTimelineIndex(clips, { '0': [{ type: 'trim', enabled: true, id: 't', params: { startTime: 0, endTime: 1 } }] },
      effects).activeTransition(2)).toBeNull()
  })

  it('respects layer order, gaps, prepared cuts and half-open boundaries', () => {
    const clips = [video('a', 0), video('b', 2), video('top', 1, 2, 1), video('last', 6)]
    const index = getTimelineIndex(clips, {}, [])
    expect(index.videosAt(2).map(item => item.id)).toEqual(['b', 'top'])
    expect(index.activeClip(3)?.id).toBe('b')
    expect(index.upcomingCut(1.8)).toBeNull()
    expect(index.activeClip(4)).toBeNull()
    expect(index.nextClip(4)?.id).toBe('last')
    const effect = getTimelineIndex(clips, {}, [crossfade('a', 'b')])
    expect(effect.preparedTransition(0.2)).toBeNull()
    expect(effect.preparedTransition(0.25)?.start).toBe(1.5)
    expect(effect.activeTransition(2.5)).toBeNull()
    expect(effect.nextTransition(2.5)).toBeNull()
  })
})

describe('render windows', () => {
  it('retains both source handles and continuous timing when a range starts mid-transition', () => {
    const clips = [video('a', 0, 8), video('b', 2, 8)]
    const ops: Record<string, MediaOperation[]> = {
      a: [{ id: 'a-trim', type: 'trim', enabled: true, params: { startTime: 1, endTime: 3 } }],
      b: [{ id: 'b-trim', type: 'trim', enabled: true, params: { startTime: 1, endTime: 3 } }]
    }
    const plan = sliceTimelineForRange(clips, ops, { startTime: 2, endTime: 2.1 }, [crossfade('a', 'b')])
    expect(plan.clips).toHaveLength(2)
    expect(plan.duration).toBeCloseTo(0.1)
    expect(plan.workDuration).toBe(1)
    expect(plan.outputOffset).toBe(0.5)
    const index = getTimelineIndex(plan.clips, plan.operationsByClip, plan.transitions)
    expect(videoSpan(plan.clips[0], plan.operationsByClip, index)).toMatchObject({
      trimStart: 2.5, trimEnd: 3.5, tail: { source: 1, timeline: 1 }
    })
    expect(videoSpan(plan.clips[1], plan.operationsByClip, index)).toMatchObject({
      trimStart: 0.5, trimEnd: 1.5, head: { source: 1, timeline: 1 }
    })
  })

  it('retains partial audio fades and cues beyond media', () => {
    const clip = video('a', 0)
    clip.mediaInfo.hasAudio = true
    const subtitles = [{ id: 'end', text: 'end', startTime: 1.5, endTime: 3 }]
    const plan = sliceTimelineForRange([clip], {}, { startTime: 1, endTime: 3 }, [],
      [{ id: 'f', clipId: 'a', kind: 'in', startOffset: 0, endOffset: 2 }], subtitles)
    expect(plan.audioFades[0]).toMatchObject({ startOffset: -1, endOffset: 1 })
    expect(plan.duration).toBe(2)
    expect(getTimelineDuration([clip], {}, subtitles)).toBe(3)
  })
})
