import { expect, it } from 'vitest'
import { findActiveSubtitles, findVisibleCues, sortSubtitles } from './subtitle-utils'
import type { SubtitleCue } from './types'

it('looks up overlapping, unsorted caption windows including long running titles', () => {
  const cues: SubtitleCue[] = Array.from({ length: 5000 }, (_, i) => ({
    text: 'Line ' + i, id: String(i), startTime: i / 4, endTime: i / 4 + i % 3 + 0.5
  })).reverse()
  cues.push({ id: 'title', text: 'Title', startTime: 2, endTime: 1200 })
  const sorted = sortSubtitles(cues)
  for (const t of [0, 0.25, 2, 12.5, 1000, 1199.99, 1200, 1252]) {
    expect(findActiveSubtitles(cues, t)).toEqual(sorted.filter(c => c.startTime <= t && c.endTime > t))
    expect(findVisibleCues(cues, t, t + 5)).toEqual(sorted.filter(c => c.startTime <= t + 5 && c.endTime > t))
  }
  expect(findActiveSubtitles(cues.slice(0, 3), 10)).toEqual([])
})
