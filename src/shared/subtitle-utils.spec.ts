// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ExportFormat, SubtitleCue } from './types'
import {
  DEFAULT_SUBTITLE_STYLE, escapeFfmpegFilterPath, findActiveSubtitles, getSoftSubtitleCodec, parseSrt,
  parseVtt, searchSubtitleCues, serializeAss, serializeSrt, serializeVtt, sliceAndShiftSubtitles, sortSubtitles
} from './subtitle-utils'

const a: SubtitleCue = { id: 'a', startTime: 0.125, endTime: 2, text: 'First line\n第二行' }
const b: SubtitleCue = { id: 'b', startTime: 3602.01, endTime: 3604.9996, text: 'Next & <last>' }

describe('subtitle file formats', () => {
  it('accepts BOM, CRLF, optional SRT index and either millisecond separator, skipping malformed/empty cues', () => {
    const input = '\uFEFF4\r\n00:00:00,125 --> 00:00:02.000\r\nFirst line\r\n第二行\r\n\r\n' +
      '2\n00:99:00,000 --> 02:00:00,000\ninvalid\n\n00:00:01,000 --> 00:00:00,000\nbackwards\n\n' +
      '3\n00:00:03,000 --> 00:00:04,000\n\nbroken\n\n00:00:05.000 --> 00:00:06.099\n字幕'
    expect(parseSrt(input)).toEqual([
      { startTime: a.startTime, endTime: a.endTime, text: a.text },
      { startTime: 5, endTime: 6.099, text: '字幕' }
    ])
  })

  it('sorts without mutating and rounds milliseconds with carry', () => {
    const input = [b, a]
    const text = serializeSrt(input)
    expect(text).toBe('1\n00:00:00,125 --> 00:00:02,000\nFirst line\n第二行\n\n2\n01:00:02,010 --> 01:00:05,000\nNext & <last>\n')
    expect(input).toEqual([b, a])
    expect(parseSrt(text)[1]).toEqual({ startTime: b.startTime, endTime: 3605, text: b.text })
    expect(serializeSrt([])).toBe('')
  })

  it('parses WebVTT header metadata, comments, IDs, settings and short or long timestamps', () => {
    const vtt = '\uFEFFWEBVTT - 字幕\r\nLanguage: zh\r\n\r\nNOTE ignore\n00:00.000 --> 00:01.000\nignored\n\n' +
      'chapter-a\n00:00.125 --> 00:02.000 align:start position:5%\nFirst line\n第二行\n\n' +
      'STYLE\n::cue {color:red}\n\n01:00:02.010 --> 01:00:05.000\nNext &amp; &lt;last&gt;'
    expect(parseVtt(vtt)).toEqual(parseSrt(serializeSrt([a, b])))
    const output = serializeVtt([b, a])
    expect(output.startsWith('WEBVTT\n\n00:00:00.125 --> 00:00:02.000')).toBe(true)
    expect(parseVtt(output)).toEqual(parseVtt(vtt))
    expect(serializeVtt([])).toBe('WEBVTT\n\n')
  })

  it('writes ASS canvas, inverted alpha and BGR colors, with the box color used by libass', () => {
    const style = { ...DEFAULT_SUBTITLE_STYLE, fontColor: '#123456', backgroundColor: '#abcdef',
      outlineColor: '#112233', position: 'top' as const }
    const script = serializeAss([b, { ...a, text: '第一行\n{\\pos(0,0)}hello\\Nworld' }], style, 1920, 1080)
    expect(script).toContain('PlayResX: 1920\nPlayResY: 1080')
    expect(script).toContain('Style: Default,Microsoft YaHei,42,&H00563412,&H00563412,&H73EFCDAB,&H73EFCDAB')
    expect(script).toContain(',3,2,0,8,0,0,48,1')
    expect(script).toContain('Dialogue: 0,0:00:00.13,0:00:02.00,Default,,0,0,0,,第一行\\N')
    expect(script).not.toMatch(/[{}]/)
    expect(script).not.toContain('hello\\Nworld')
    expect(serializeAss([], { ...style, backgroundOpacity: 100 }, 16, 16)).toContain('&H00EFCDAB')
    const outline = serializeAss([], { ...style, backgroundOpacity: 0, position: 'center' }, 16, 16)
    expect(outline).toContain('&H00332211,&HFFEFCDAB')
    expect(outline).toContain('Style: Default,Microsoft YaHei,10,')
    expect(outline).toContain(',1,2,0,5,0,0,1,1')
    expect(serializeAss([], DEFAULT_SUBTITLE_STYLE, 16, 16)).toContain(',3,2,0,2,0,0,1,1')
    expect(serializeAss([], { ...style, marginV: 12 }, 320, 180)).toContain(',3,2,0,8,0,0,12,1')
  })

  it('escapes the filter option and apostrophes inside a quoted graph argument', () => {
    expect(escapeFfmpegFilterPath("D:\\A, [1]; B\\it's.ass")).toBe("D\\:/A, [1]; B/it\\'\\''s.ass")
    expect(escapeFfmpegFilterPath('/tmp/x:y\\z.ass')).toBe('/tmp/x\\:y\\\\z.ass')
    expect(escapeFfmpegFilterPath('\\\\host\\shared\\a.ass')).toBe('//host/shared/a.ass')
  })
})

describe('timeline subtitle operations', () => {
  const first = { ...a, startTime: 1, endTime: 4, speaker: 'Li', clipId: 'video', words: [
    { text: 'First', startTime: 1, endTime: 2 }, { text: 'line', startTime: 2, endTime: 3.5, confidence: 0.8 }
  ] }
  const second = { ...b, startTime: 3, endTime: 6, text: 'FIRST', speaker: 'Bo' }
  it('intersects both cue and word times, preserving metadata and excluding zero/near-zero fragments', () => {
    const cues = [second, first, { ...a, endTime: 2.250001 }]
    expect(sliceAndShiftSubtitles(cues, { startTime: 2.25, endTime: 4.5 })).toEqual([
      { ...first, startTime: 0, endTime: 1.75, words: [{ text: 'line', startTime: 0, endTime: 1.25, confidence: 0.8 }] },
      { ...second, startTime: 0.75, endTime: 2.25 }
    ])
    expect(first.words[1].startTime).toBe(2)
    expect(sliceAndShiftSubtitles([second, first])).toEqual([first, second])
    expect(sliceAndShiftSubtitles([first, second], { startTime: 6, endTime: 8 })).toEqual([])
  })

  it('finds overlapping active cues on a half-open interval and searches literal text', () => {
    const cues = [second, first]
    expect(findActiveSubtitles(cues, 3)).toEqual([first, second])
    expect(findActiveSubtitles(cues, 4)).toEqual([second])
    expect(searchSubtitleCues(cues, ' first ')).toEqual(sortSubtitles(cues))
    expect(searchSubtitleCues(cues, 'FIRST', { caseSensitive: true })).toEqual([second])
    expect(searchSubtitleCues(cues, '第二', { speaker: 'Li', clipId: 'video' })).toEqual([first])
    expect(searchSubtitleCues(cues, '.*')).toEqual([])
  })

  it('selects the subtitle encoder for each output container', () => {
    const codecs = { mp4: 'mov_text', mov: 'mov_text', mkv: 'srt', webm: 'webvtt',
      gif: null, webp: null, mp3: null, wav: null, flac: null, aac: null, opus: null } satisfies Record<ExportFormat, unknown>
    for (const format of Object.keys(codecs) as ExportFormat[]) expect(getSoftSubtitleCodec(format)).toBe(codecs[format])
  })
})
