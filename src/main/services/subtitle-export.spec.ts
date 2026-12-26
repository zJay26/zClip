// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ExportFormat, ExportOptions, SubtitleCue, TimelineClip } from '../../shared/types'
import { DEFAULT_SUBTITLE_STYLE, parseSrt } from '../../shared/subtitle-utils'
import { makeMediaFixture } from '../test/media-fixture'
import { cancelExport, startTimelineExport } from './export-service'
import { validateExportOptions } from './export-validation'
import * as ffmpeg from './ffmpeg'
import * as hardware from './hardware-encoder'
import { getMediaInfo } from './media-engine'

const win = { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow
const cues: SubtitleCue[] = [{ id: 'c', startTime: 0.5, endTime: 1.25, text: 'Subtitle' }]
const style = { ...DEFAULT_SUBTITLE_STYLE, fontFamily: 'Arial', fontSize: 24, marginV: 8 }
let dir: string, clip: TimelineClip

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "zclip subtitle's [test],"))
  const filePath = makeMediaFixture(dir)
  const mediaInfo = await getMediaInfo(filePath)
  clip = { id: 'v', groupId: 'g', track: 'video', trackIndex: 0, startTime: 0,
    duration: mediaInfo.duration, filePath, mediaInfo, embeddedAudioEnabled: false }
})
beforeEach(() => {
  vi.spyOn(os, 'tmpdir').mockReturnValue(dir)
  vi.spyOn(hardware, 'detectPreferredH264Encoder').mockResolvedValue('software')
})
afterEach(() => vi.restoreAllMocks())
afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })

function options(format: ExportFormat, patch: Partial<ExportOptions> = {}): ExportOptions {
  return { format, resolution: 'original', quality: 'high', outputPath: path.join(dir, 'out.' + format), ...patch }
}
function render(opts: ExportOptions, subtitles = cues, source = clip) {
  return startTimelineExport([source], {}, opts, win, [], [], subtitles, style)
}
function brightPixels(output: string, time: number): number {
  const pixels = execFileSync(ffmpeg.ffmpegPath, ['-v', 'error', '-ss', String(time), '-i', output, '-frames:v', '1',
    '-an', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true })
  expect(pixels.length).toBe(160 * 96)
  return pixels.filter(pixel => pixel > 100).length
}
async function streams(output: string) {
  return (await ffmpeg.probe(output)).streams as Array<{ codec_type: string; codec_name: string }>
}

describe('timeline subtitle export with FFmpeg', () => {
  it('burns visible glyphs on active frames by default and removes the generated ASS', async () => {
    const opts = options('mp4')
    const opened = vi.spyOn(fs, 'open')
    await render(opts)
    expect(opened.mock.calls.filter(([file]) => String(file).endsWith('.ass'))).toHaveLength(1)
    expect((await fs.readdir(dir)).filter(file => file.endsWith('.ass'))).toEqual([])
    expect((await streams(opts.outputPath)).some(s => s.codec_type === 'subtitle')).toBe(false)
    expect(brightPixels(opts.outputPath, 0.2)).toBeLessThan(5)
    expect(brightPixels(opts.outputPath, 0.8)).toBeGreaterThan(40)
  })

  it.each(['mkv', 'mp4', 'mov', 'webm'] as const)('muxes and decodes a real %s subtitle track and removes its source', async format => {
    const opts = options(format, { subtitleMode: 'soft' })
    const opened = vi.spyOn(fs, 'open')
    await render(opts)
    const extension = format === 'webm' ? '.vtt' : '.srt'
    expect(opened.mock.calls.filter(([file]) => String(file).endsWith(extension))).toHaveLength(1)
    expect((await fs.readdir(dir)).filter(file => file.endsWith(extension))).toEqual([])
    expect(await streams(opts.outputPath)).toContainEqual(expect.objectContaining({
      codec_type: 'subtitle', codec_name: format === 'mkv' ? 'subrip' : format === 'webm' ? 'webvtt' : 'mov_text'
    }))
    const decoded = execFileSync(ffmpeg.ffmpegPath, ['-v', 'error', '-i', opts.outputPath, '-map', '0:s:0', '-f', 'srt', '-'],
      { encoding: 'utf8', windowsHide: true })
    expect(parseSrt(decoded)).toEqual([{ startTime: 0.5, endTime: 1.25, text: 'Subtitle' }])
  })

  it('clips and shifts subtitle packets at both range boundaries', async () => {
    const opts = options('mkv', { subtitleMode: 'soft', range: { startTime: 0.75, endTime: 1.75 } })
    await render(opts, [...cues, { id: 'tail', startTime: 1.5, endTime: 2, text: 'Tail' },
      { id: 'outside', startTime: 0, endTime: 0.75, text: 'Before' }])
    const decoded = execFileSync(ffmpeg.ffmpegPath, ['-v', 'error', '-i', opts.outputPath, '-map', '0:s:0', '-f', 'srt', '-'],
      { encoding: 'utf8', windowsHide: true })
    expect(parseSrt(decoded)).toEqual([{ startTime: 0, endTime: 0.5, text: 'Subtitle' },
      { startTime: 0.75, endTime: 1, text: 'Tail' }])
  })

  it('omits both the subtitle stream and visible text for none', async () => {
    const opts = options('mp4', { subtitleMode: 'none' })
    const opened = vi.spyOn(fs, 'open')
    await render(opts)
    expect(opened.mock.calls.filter(([file]) => String(file).includes('zclip-subtitles-'))).toEqual([])
    expect((await streams(opts.outputPath)).some(s => s.codec_type === 'subtitle')).toBe(false)
    expect(brightPixels(opts.outputPath, 0.8)).toBeLessThan(5)
  })

  it.each(['gif', 'webp'] as const)('burns into %s and rejects soft mode for the container', async format => {
    const opts = options(format, { subtitleMode: 'burn_in' })
    await render(opts)
    expect(await streams(opts.outputPath)).toContainEqual(expect.objectContaining({ codec_type: 'video' }))
    expect(() => validateExportOptions({ ...opts, subtitleMode: 'soft' })).toThrow(/字幕/)
    expect((await fs.readdir(dir)).filter(file => file.endsWith('.ass'))).toEqual([])
  })

  it('ignores subtitles on audio output and validates unknown subtitle modes', async () => {
    const opts = options('wav')
    const opened = vi.spyOn(fs, 'open')
    await render(opts, cues, { ...clip, embeddedAudioEnabled: true })
    expect((await streams(opts.outputPath)).map(s => s.codec_type)).toEqual(['audio'])
    expect(opened.mock.calls.filter(([file]) => String(file).includes('zclip-subtitles-'))).toEqual([])
    expect(() => validateExportOptions({ ...opts, subtitleMode: 'invalid' } as unknown as ExportOptions)).toThrow(/字幕/)
  })

  it('keeps the same SRT through a failed hardware encode and a real software retry', async () => {
    vi.mocked(hardware.detectPreferredH264Encoder).mockResolvedValue('nvenc')
    vi.spyOn(hardware, 'getH264EncoderArgs').mockImplementationOnce(() => ['-c:v', 'missing_test_encoder'])
    const runs = vi.spyOn(ffmpeg, 'runFFmpeg')
    const opts = options('mp4', { subtitleMode: 'soft' })
    await render(opts)
    const inputs = runs.mock.calls.map(([args]) => args.find(arg => arg.endsWith('.srt')))
    expect(inputs).toHaveLength(2)
    expect(inputs[0]).toMatch(/zclip-subtitles-/)
    expect(inputs[1]).toBe(inputs[0])
    await expect(fs.stat(inputs[0]!)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await streams(opts.outputPath)).toContainEqual(expect.objectContaining({ codec_type: 'subtitle' }))
  })

  it('honors cancellation during preparation before any encoder starts', async () => {
    const runs = vi.spyOn(ffmpeg, 'runFFmpeg')
    const rendering = render(options('mp4'))
    await cancelExport()
    await rendering
    expect(runs).not.toHaveBeenCalled()
    expect((await fs.readdir(dir)).filter(file => file.endsWith('.ass'))).toEqual([])
  })

  it('cleans up subtitle files on encoder error and cancellation', async () => {
    const opts = options('mkv', { subtitleMode: 'soft' })
    await expect(render(opts, cues, { ...clip, filePath: path.join(dir, 'missing.mkv') })).rejects.toThrow()
    expect((await fs.readdir(dir)).filter(file => file.endsWith('.srt'))).toEqual([])
    const launch = ffmpeg.runFFmpeg
    let cancel: Promise<void> | undefined
    vi.spyOn(ffmpeg, 'runFFmpeg').mockImplementationOnce((...args) => {
      const job = launch(...args)
      queueMicrotask(() => { cancel = cancelExport() })
      return job
    })
    await render(opts)
    expect(cancel).toBeDefined()
    await cancel
    expect((await fs.readdir(dir)).filter(file => file.endsWith('.srt'))).toEqual([])
  })
})
