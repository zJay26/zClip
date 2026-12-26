// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import type { ExportOptions, TimelineClip } from '../../shared/types'
import { commitExportOutput, startExport, startTimelineExport } from './export-service'
import { ffmpegPath, probe } from './ffmpeg'
import * as encoder from './ffmpeg'
import { getMediaInfo } from './media-engine'
import * as hardware from './hardware-encoder'

const win = { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow
let dir: string
let left: TimelineClip
let right: TimelineClip
let white: TimelineClip
function ffmpeg(args: string[]) {
  return execFileSync(ffmpegPath, ['-nostdin', '-loglevel', 'error', ...args], { windowsHide: true, timeout: 20_000 })
}

async function source(id: string, startTime: number, filter: string): Promise<TimelineClip> {
  const filePath = path.join(dir, id + '.mkv')
  ffmpeg(['-f', 'lavfi', '-i', filter, '-f', 'lavfi', '-i', 'sine=f=400:r=48000:d=2',
    '-c:v', 'ffv1', '-c:a', 'pcm_s16le', filePath])
  const mediaInfo = await getMediaInfo(filePath)
  return { id, groupId: id, startTime, duration: 2, filePath, mediaInfo, track: 'video', trackIndex: 0,
    embeddedAudioEnabled: false }
}

function opts(id: string, patch: Partial<ExportOptions> = {}): ExportOptions {
  return { format: 'mp4', resolution: 'original', quality: 'high', ...patch,
    outputPath: path.join(dir, id + '.' + (patch.format || 'mp4')) }
}

function gray(output: string, time: number) {
  const pixels = ffmpeg(['-ss', String(time), '-i', output, '-frames:v', '1', '-an', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'])
  expect(pixels.length).toBeGreaterThan(0)
  return pixels.reduce((sum, v) => sum + v, 0) / pixels.length
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'zclip-window-'))
  vi.spyOn(hardware, 'detectPreferredH264Encoder').mockResolvedValue('software')
  left = await source('flash', 0, "color=black:s=160x90:r=20:d=2,drawbox=color=white:t=fill:enable='between(t,1.65,1.85)'")
  right = await source('black', 2, 'color=black:s=160x90:r=20:d=2')
  white = await source('white', 0, 'color=white:s=90x160:r=25:d=2')
})

afterAll(async () => {
  vi.restoreAllMocks()
  if (dir) await rm(dir, { recursive: true, force: true })
})

describe('range rendering with bundled ffmpeg', () => {
  it('shows the moving source at the cut, including an export of just the second half', async () => {
    const effect = { id: 'cut', leftClipId: left.id, rightClipId: right.id,
      type: 'crossfade' as const, startOffset: -0.5, endOffset: 0.5 }
    const whole = opts('full')
    const half = opts('half', { range: { startTime: 2, endTime: 2.5 } })
    await startTimelineExport([left, right], {}, whole, win, [effect])
    await startTimelineExport([left, right], {}, half, win, [effect])
    // At t=2 the left decoder should show t=1.75. Cloning its last
    // (black) frame, or dropping the left source, would give black here.
    const value = gray(whole.outputPath, 2)
    expect(value).toBeGreaterThan(110)
    expect(value).toBeLessThan(145)
    expect(Math.abs(gray(half.outputPath, 0) - value)).toBeLessThan(8)
    expect(gray(half.outputPath, 0.4)).toBeLessThan(10)
  })

  it('preserves the phase of a partial audio fade', async () => {
    const output = opts('ramp', { format: 'wav', range: { startTime: 1, endTime: 1.5 } })
    await startTimelineExport([{ ...left, embeddedAudioEnabled: true }], {}, output, win, [],
      [{ id: 'ramp', clipId: left.id, kind: 'in', startOffset: 0, endOffset: 2 }])
    const pcm = ffmpeg(['-i', output.outputPath, '-ac', '1', '-ar', '48000', '-f', 's16le', '-'])
    expect(pcm.length / 2).toBeCloseTo(24_000, -1)
    const start = new Int16Array(pcm.buffer, pcm.byteOffset, 2400)
    const peak = start.reduce((max, v) => Math.max(max, Math.abs(v)), 0)
    expect(peak).toBeGreaterThan(1960)
    expect(peak).toBeLessThan(2210)
  })

  it('keeps the project canvas and FPS, preserving partial visual fades', async () => {
    const output = opts('visual', { range: { startTime: 3, endTime: 3.5 } })
    const second = { ...white, startTime: 2 }
    await startTimelineExport([left, second], { [second.id]: [
      { id: 'fade', enabled: true, type: 'fade', params: { fadeIn: 2, fadeOut: 0 } }
    ] }, output, win)
    const info = (await probe(output.outputPath)).streams as { width: number; height: number; r_frame_rate: string }[]
    expect(info[0]).toMatchObject({ width: 160, height: 90, r_frame_rate: '20/1' })
    // The white portrait occupies 90/160 of the height-scaled width.
    const first = gray(output.outputPath, 0)
    expect(first).toBeGreaterThan(30)
    expect(first).toBeLessThan(50)
  })

  it('renders a caption beyond the source over the remaining canvas', async () => {
    const output = opts('tail', { range: { startTime: 2, endTime: 3 } })
    await startTimelineExport([left], {}, output, win, [], [],
      [{ text: 'tail', id: 'tail', startTime: 1.8, endTime: 3 }])
    const metadata = await probe(output.outputPath)
    expect(Number((metadata.format as { duration: string }).duration)).toBeCloseTo(1, 1)
    expect(gray(output.outputPath, 0.5)).toBeGreaterThan(0.2)
  })

  it('renders a standalone title without media or enabled subtitles', async () => {
    const output = opts('title-only', {
      subtitleMode: 'none', range: { startTime: 0.25, endTime: 1.25 },
      projectSettings: { canvas: { preset: 'custom', width: 320, height: 180, backgroundColor: '#000000' }, frameRate: 20 }
    })
    await startTimelineExport([], {}, output, win, [], [], [
      { id: 'title', text: 'Title', startTime: 0.5, endTime: 1.5, title: {
        x: 50, y: 50, bold: true, fontColor: '#FFFFFF', fontSize: 48, backgroundColor: '#000000', backgroundOpacity: 0
      } }
    ])
    const info = await getMediaInfo(output.outputPath)
    expect(info).toMatchObject({ width: 320, height: 180, fps: 20, hasVideo: true, hasAudio: false })
    expect(info.duration).toBeCloseTo(1, 1)
    expect(gray(output.outputPath, 0)).toBeLessThan(0.5)
    expect(gray(output.outputPath, 0.5)).toBeGreaterThan(1)
  })

  it('re-encodes a complete bounded fast-path range when the first output exceeds its budget', async () => {
    const output = opts('size', { targetSizeMB: 0.1, range: { startTime: 0.5, endTime: 1.75 } })
    const launch = encoder.runFFmpeg
    const runs = vi.spyOn(encoder, 'runFFmpeg').mockImplementationOnce((...args) => {
      const job = launch(...args)
      // Force a deterministic overshoot even on our tiny solid-color test.
      return { ...job, promise: job.promise.then(async value => {
        await appendFile(args[0][args[0].length - 1], Buffer.alloc(110_000))
        return value
      }) }
    })
    try {
      await startTimelineExport([left], {}, output, win, [], [], [], undefined, undefined, true)
      expect(runs).toHaveBeenCalledTimes(2)
      const [first, retry] = runs.mock.calls.map(([args]) => args)
      expect(first).toContain('libx264')
      expect(retry).toContain('0.500000')
      expect(retry).toContain('1.250000')
      expect(retry.join(' ')).not.toContain('overlay=')
      expect(parseInt(retry[retry.indexOf('-b:v') + 1])).toBeLessThan(parseInt(first[first.indexOf('-b:v') + 1]))
      expect((await stat(output.outputPath)).size).toBeLessThanOrEqual(100_000)
      expect((await getMediaInfo(output.outputPath)).duration).toBeCloseTo(1.25, 1)
    } finally {
      runs.mockRestore()
    }
  })

  it('protects a previous file if the second encode still exceeds the limit', async () => {
    const output = opts('oversize', { targetSizeMB: 0.1 })
    await writeFile(output.outputPath, 'original')
    const launch = encoder.runFFmpeg
    const runs = vi.spyOn(encoder, 'runFFmpeg').mockImplementation((...args) => {
      const job = launch(...args)
      return { ...job, promise: job.promise.then(async value => {
        await appendFile(args[0][args[0].length - 1], Buffer.alloc(110_000))
        return value
      }) }
    })
    try {
      await expect(startTimelineExport([left], {}, output, win)).rejects.toThrow(/超出目标大小/)
      expect(runs).toHaveBeenCalledTimes(2)
      expect(await readFile(output.outputPath, 'utf8')).toBe('original')
    } finally {
      runs.mockRestore()
    }
  })

  it('never overwrites a racing destination or publishes after cancellation', async () => {
    const dest = path.join(dir, 'existing.mp4')
    const temp = path.join(dir, 'temporary.mp4')
    await writeFile(dest, 'original')
    await writeFile(temp, 'replacement')
    await expect(commitExportOutput(temp, dest, true)).rejects.toMatchObject({ code: 'EEXIST' })
    await expect(commitExportOutput(temp, dest, false, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
    expect(await readFile(dest, 'utf8')).toBe('original')
  })

  it.each(['source', 'timeline'])('rejects cancellation during %s output verification', async kind => {
    const output = opts('cancel-' + kind)
    const controller = new AbortController()
    const verify = vi.spyOn(encoder, 'probe').mockImplementationOnce(async () => {
      controller.abort()
      return { streams: [{ codec_type: 'video' }] }
    })
    try {
      const promise = kind === 'source'
        ? startExport(left.mediaInfo, [], output, win, [], undefined, controller.signal)
        : startTimelineExport([left], {}, output, win, [], [], [], undefined, controller.signal)
      await expect(promise).rejects.toMatchObject({ name: 'AbortError' })
      expect(verify).toHaveBeenCalledTimes(1)
      await expect(stat(output.outputPath)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      verify.mockRestore()
    }
  })
})
