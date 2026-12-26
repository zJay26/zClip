import type { AgentClipSummary, ClipTranscript, TimelineMappedInterval } from './agent-types'
import type { SubtitleCue } from './types'

/** Preserve verbatim punctuation and spaces where word alignment permits it.
 * A number of ASR providers trim leading spaces on each individual token. */
export function textForWordRange(text: string, words: { text: string }[], start: number, end: number): string {
  if (start === 0 && end === words.length) return text
  let cursor = 0
  const offsets: number[] = []
  for (const word of words) {
    const part = word.text.trim()
    const index = text.indexOf(part, cursor)
    if (index < 0 || !part) {
      return words.slice(start, end).map(w => w.text.trim()).join(' ').trim() || text
    }
    offsets.push(index)
    cursor = index + part.length
  }
  return text.slice(start === 0 ? 0 : offsets[start], offsets[end]).trim() || text
}

export function mapMediaTimeToTimeline(time: number, clip?: AgentClipSummary): number | null {
  if (!clip || time < clip.trimStart || time > clip.trimEnd || !(clip.speedRate > 0)) return null
  return clip.startTime + (time - clip.trimStart) / clip.speedRate
}

export function mapMediaIntervalToTimeline(start: number, end: number, clip?: AgentClipSummary): TimelineMappedInterval | null {
  const mediaStart = Math.max(start, clip?.trimStart ?? start)
  const mediaEnd = Math.min(end, clip?.trimEnd ?? end)
  if (mediaEnd <= mediaStart) return null
  return { mediaStart, mediaEnd, timelineStart: mapMediaTimeToTimeline(mediaStart, clip),
    timelineEnd: mapMediaTimeToTimeline(mediaEnd, clip), duration: mediaEnd - mediaStart }
}

export function transcriptToSubtitles(transcript: ClipTranscript, clip?: AgentClipSummary): Omit<SubtitleCue, 'id'>[] {
  return mapTranscriptSegmentsToTimeline(transcript.segments, clip)
}

export function mapTranscriptSegmentsToTimeline(segments: ClipTranscript['segments'], clip?: AgentClipSummary): Omit<SubtitleCue, 'id'>[] {
  return segments.flatMap(segment => {
    const range = mapMediaIntervalToTimeline(segment.start, segment.end, clip)
    if (!range) return []
    let first = -1
    let last = -1
    const words = segment.words?.flatMap((word, index) => {
      const interval = mapMediaIntervalToTimeline(Math.max(range.mediaStart, word.start), Math.min(range.mediaEnd, word.end), clip)
      if (!interval) return []
      if (first < 0) first = index
      last = index
      return [{ text: word.text, startTime: interval.timelineStart ?? interval.mediaStart,
        endTime: interval.timelineEnd ?? interval.mediaEnd, confidence: word.confidence }]
    })
    if (segment.words?.length && !words?.length) return []
    const text = segment.words?.length ? textForWordRange(segment.text, segment.words, first, last + 1) : segment.text
    return [{ ...(clip && { clipId: clip.id }), startTime: range.timelineStart ?? range.mediaStart,
      endTime: range.timelineEnd ?? range.mediaEnd, text,
      ...(words && { words }), ...(segment.speaker && { speaker: segment.speaker }) }]
  })
}
