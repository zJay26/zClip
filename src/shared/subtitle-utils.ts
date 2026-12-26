import type { ExportFormat, ExportRange, SubtitleCue, SubtitleStyle } from './types'

export const DEFAULT_SUBTITLE_STYLE: SubtitleStyle = {
  fontFamily: 'Microsoft YaHei', fontSize: 42, fontColor: '#FFFFFF',
  backgroundColor: '#000000', backgroundOpacity: 55, outlineColor: '#000000',
  outlineWidth: 2, position: 'bottom', marginV: 48
}

type TimedText = Omit<SubtitleCue, 'id'>

function timestamp(value: string, vtt: boolean): number {
  const match = vtt
    ? /^(?:(\d{2,}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/.exec(value)
    : /^(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})$/.exec(value)
  if (!match) return NaN
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000
}

function parseTimedText(content: string, vtt: boolean): TimedText[] {
  const cues: TimedText[] = []
  const blocks = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n+/)
  for (const block of blocks) {
    const lines = block.trim().split('\n')
    if (vtt && /^(?:WEBVTT|NOTE|STYLE|REGION)(?:[ \t]|$)/.test(lines[0])) continue
    const index = lines[0].includes('-->') ? 0 : 1
    if (index === 1 && !vtt && !/^\d+$/.test(lines[0].trim())) continue
    const timing = /^(\S+)[ \t]+-->[ \t]+(\S+)(.*)$/.exec(lines[index]?.trim() ?? '')
    if (!timing || (!vtt && timing[3])) continue
    const startTime = timestamp(timing[1], vtt)
    const endTime = timestamp(timing[2], vtt)
    let text = lines.slice(index + 1).join('\n')
    if (Number.isFinite(endTime) && endTime > startTime && text.trim()) {
      if (vtt) text = text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      cues.push({ startTime, endTime, text })
    }
  }
  return cues
}

export function parseSrt(content: string): TimedText[] {
  return parseTimedText(content, false)
}

export function parseVtt(content: string): TimedText[] {
  return parseTimedText(content, true)
}

/** Shift word timestamps with the cue body, or clip them to a newly resized cue. */
export function retimeSubtitle(cue: SubtitleCue, startTime: number, endTime: number, shift = 0) {
  const words = cue.words?.flatMap(word => {
    const start = Math.max(startTime, word.startTime + shift)
    const end = Math.min(endTime, word.endTime + shift)
    return end > start ? [{ ...word, startTime: start, endTime: end }] : []
  })
  return { startTime, endTime, ...(words && { words }) }
}

export function sortSubtitles(cues: SubtitleCue[]): SubtitleCue[] {
  return [...cues].sort((a, b) => a.startTime - b.startTime || a.endTime - b.endTime)
}

function formatTime(seconds: number, format: 'srt' | 'vtt' | 'ass'): string {
  const scale = format === 'ass' ? 100 : 1000
  const ticks = Math.round(seconds * scale)
  const pad = (n: number, width: number) => String(n).padStart(width, '0')
  const hours = pad(Math.floor(ticks / (3600 * scale)), format === 'ass' ? 1 : 2)
  const minutes = pad(Math.floor(ticks / (60 * scale)) % 60, 2)
  const whole = pad(Math.floor(ticks / scale) % 60, 2)
  const fraction = pad(ticks % scale, format === 'ass' ? 2 : 3)
  return `${hours}:${minutes}:${whole}${format === 'srt' ? ',' : '.'}${fraction}`
}

function serializeTimedText(cues: SubtitleCue[], format: 'srt' | 'vtt'): string {
  const blocks = sortSubtitles(cues.filter(cue => !cue.title)).map((cue, i) => {
    const times = `${formatTime(cue.startTime, format)} --> ${formatTime(cue.endTime, format)}`
    // Blank lines delimit records in both formats. Preserve the visual line break.
    const text = cue.text.trim().replace(/\r\n?/g, '\n').replace(/^[ \t]*$/gm, '\u200b')
    return format === 'srt' ? `${i + 1}\n${times}\n${text}\n`
      : `${times}\n${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}\n`
  })
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + blocks.join('\n')
}

export function serializeSrt(cues: SubtitleCue[]): string {
  return serializeTimedText(cues, 'srt')
}

export function serializeVtt(cues: SubtitleCue[]): string {
  return serializeTimedText(cues, 'vtt')
}

function assColor(rgb: string, opacity = 100): string {
  const alpha = Math.round(255 * (100 - opacity) / 100).toString(16).padStart(2, '0')
  return `&H${alpha}${rgb.slice(5, 7)}${rgb.slice(3, 5)}${rgb.slice(1, 3)}`.toUpperCase()
}

// Keep the default caption legible on small source canvases. Explicit size and margin choices stay in pixels.
export function fitDefaultCaption(style: SubtitleStyle, height: number): SubtitleStyle {
  if (height >= 540 || style.fontSize !== DEFAULT_SUBTITLE_STYLE.fontSize || style.marginV !== DEFAULT_SUBTITLE_STYLE.marginV) return style
  return { ...style, fontSize: Math.max(10, Math.round(style.fontSize * height / 540)), marginV: Math.round(style.marginV * height / 540) }
}

export function serializeAss(cues: SubtitleCue[], style: SubtitleStyle, canvasWidth: number, canvasHeight: number): string {
  style = fitDefaultCaption(style, canvasHeight)
  const primary = assColor(style.fontColor)
  const back = assColor(style.backgroundColor, style.backgroundOpacity)
  const boxed = style.backgroundOpacity > 0
  // libass paints BorderStyle 3 with OutlineColour. A zero outline
  // suppresses the box entirely, even with a fully opaque background.
  const outline = boxed ? back : assColor(style.outlineColor)
  const outlineWidth = boxed ? Math.max(1, style.outlineWidth) : style.outlineWidth
  const font = style.fontFamily.replace(/[,\x00-\x1f\x7f]/g, ' ').trim()
  const alignment = { bottom: 2, center: 5, top: 8 }[style.position]
  const titles = new Map<SubtitleCue, string>()
  const titleStyles: string[] = []
  for (const cue of cues) {
    const title = cue.title
    if (!title) continue
    const name = `Title${titles.size}`
    titles.set(cue, name)
    const color = assColor(title.fontColor)
    const box = assColor(title.backgroundColor, title.backgroundOpacity)
    titleStyles.push(`Style: ${name},${font},${title.fontSize},${color},${color},${box},${box},${title.bold ? -1 : 0},0,0,0,100,100,0,0,3,1,0,5,0,0,0,1`)
  }
  const lines = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${canvasWidth}`, `PlayResY: ${canvasHeight}`,
    'ScaledBorderAndShadow: yes', '', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${font},${style.fontSize},${primary},${primary},${outline},${back},0,0,0,0,100,100,0,0,${boxed ? 3 : 1},${outlineWidth},0,${alignment},0,0,${style.marginV},1`,
    ...titleStyles, '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ]
  for (const cue of sortSubtitles(cues)) {
    const text = cue.text.replace(/[{}]/g, c => c === '{' ? '｛' : '｝')
      .replace(/\\(?=[Nnh])/g, '\\\u200b').replace(/\r\n?|\n/g, '\\N').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    const pos = cue.title
      ? `{\\an5\\pos(${Math.round(cue.title.x * canvasWidth / 100)},${Math.round(cue.title.y * canvasHeight / 100)})}`
      : ''
    lines.push(`Dialogue: ${cue.title ? 1 : 0},${formatTime(cue.startTime, 'ass')},${formatTime(cue.endTime, 'ass')},${titles.get(cue) ?? 'Default'},,0,0,0,,${pos}${text}`)
  }
  return lines.join('\n') + '\n'
}

// The caller surrounds this value with single quotes in the graph (no shell).
// First escape the filter option, then close/escape/reopen any graph-level quote.
export function escapeFfmpegFilterPath(filePath: string): string {
  const normalized = /^(?:[A-Za-z]:|\\\\)/.test(filePath) ? filePath.replace(/\\/g, '/') : filePath
  return normalized.replace(/[\\:']/g, '\\$&').replace(/'/g, "'\\''")
}

export function sliceAndShiftSubtitles(cues: SubtitleCue[], range?: ExportRange): SubtitleCue[] {
  const { startTime, endTime } = range ?? { startTime: 0, endTime: Infinity }
  function intersect<T extends ExportRange>(item: T): T[] {
    const start = Math.max(startTime, item.startTime)
    const end = Math.min(endTime, item.endTime)
    // SRT and WebVTT resolve milliseconds. Allow for floating-point subtraction at the boundary.
    if (end <= start || end - start < 0.001 - Number.EPSILON * end) return []
    return [{ ...item, startTime: start - startTime, endTime: end - startTime }]
  }
  return sortSubtitles(cues.flatMap(intersect).map(cue =>
    cue.words ? { ...cue, words: cue.words.flatMap(intersect) } : cue))
}

// Store mutations replace the array. Weak keys allow past documents to be discarded.
const cueIndex = new WeakMap<SubtitleCue[], { list: SubtitleCue[]; maxEnd: Float64Array }>()

/** Query a time span or a single instant, even with long titles over many short captions. */
export function findVisibleCues(cues: SubtitleCue[], start: number, end: number): SubtitleCue[] {
  if (!cues.length) return []
  let index = cueIndex.get(cues)
  if (!index) {
    const list = sortSubtitles(cues)
    const maxEnd = new Float64Array(list.length * 4)
    const build = (node: number, lo: number, hi: number): number => {
      const mid = (lo + hi) >>> 1
      return maxEnd[node] = hi === lo + 1 ? list[lo].endTime :
        Math.max(build(node * 2, lo, mid), build(node * 2 + 1, mid, hi))
    }
    build(1, 0, list.length)
    index = { list, maxEnd }
    cueIndex.set(cues, index)
  }
  const { list, maxEnd } = index
  const result: SubtitleCue[] = []
  function collect(node: number, lo: number, hi: number) {
    if (maxEnd[node] <= start || list[lo].startTime > end) return
    if (hi === lo + 1) {
      result.push(list[lo])
      return
    }
    const mid = (lo + hi) >>> 1
    collect(node * 2, lo, mid)
    collect(node * 2 + 1, mid, hi)
  }
  collect(1, 0, list.length)
  return result
}

export function findActiveSubtitles(cues: SubtitleCue[], time: number): SubtitleCue[] {
  return findVisibleCues(cues, time, time)
}

export function searchSubtitleCues(cues: SubtitleCue[], query: string, options: {
  caseSensitive?: boolean; speaker?: string; clipId?: string
} = {}): SubtitleCue[] {
  const normalize = (s: string) => options.caseSensitive ? s : s.toLowerCase()
  const needle = normalize(query.trim())
  return sortSubtitles(cues.filter(cue => normalize(cue.text).includes(needle) &&
    (options.speaker === undefined || cue.speaker === options.speaker) &&
    (options.clipId === undefined || cue.clipId === options.clipId)))
}

export function getSoftSubtitleCodec(format: ExportFormat): 'mov_text' | 'srt' | 'webvtt' | null {
  switch (format) {
    case 'mp4': case 'mov': return 'mov_text'
    case 'mkv': return 'srt'
    case 'webm': return 'webvtt'
    default: return null
  }
}
