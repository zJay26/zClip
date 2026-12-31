// @vitest-environment node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { ffmpegPath, probe } from './ffmpeg'
import { startTimelineExport } from './export-service'
import { getMediaInfo } from './media-engine'
import { getTimelinePreviews } from './media-preview'
import { privacyFilter } from './privacy-filter'
import * as hardware from './hardware-encoder'
import { DEFAULT_SUBTITLE_STYLE } from '../../shared/subtitle-utils'
import type { MediaOperation, PrivacyParams, SubtitleCue, TimelineClip } from '../../shared/types'

const win = { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow
const title: SubtitleCue = {
  id: 'title', text: 'Title', startTime: 0.2, endTime: 0.8,
  title: { x: 50, y: 25, fontSize: 25, fontColor: '#FFFFFF', backgroundColor: '#141414', backgroundOpacity: 30, bold: true }
}
let folder: string
vi.mock('electron', () => ({ app: { getPath: () => folder } }))
let image: TimelineClip
const run = (...args: string[]) => execFileSync(ffmpegPath, ['-nostdin', '-loglevel', 'error', ...args], {
  windowsHide: true, timeout: 15_000
})
const sample = (file: string, time: number) => run('-ss', String(time), '-i', file, '-frames:v', '1',
  '-an', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1')
const opts = (name: string) => ({
  format: 'mp4', resolution: 'original', quality: 'high', outputPath: path.join(folder, name + '.mp4')
} as const)
const operation = (mode: PrivacyParams['mode']): MediaOperation => ({
  id: 'privacy', type: 'privacy', enabled: true, params: { mode, x: 0, y: 0, width: 50, height: 100, strength: 40 }
})
const trim: MediaOperation = { id: 'trim', type: 'trim', enabled: true, params: { startTime: 1, endTime: 2 } }

beforeAll(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'zclip-still-'))
  vi.spyOn(hardware, 'detectPreferredH264Encoder').mockResolvedValue('software')
  const filePath = path.join(folder, 'my still.png')
  run('-f', 'lavfi', '-i', 'color=black:s=160x96:d=1', '-frames:v', '1', '-update', '1', filePath)
  const mediaInfo = await getMediaInfo(filePath)
  image = { id: 'i', groupId: 'gi', track: 'video', trackIndex: 0, startTime: 0, duration: mediaInfo.duration, filePath, mediaInfo }
})
afterAll(async () => {
  vi.restoreAllMocks()
  if (folder) await fs.rm(folder, { recursive: true, force: true })
})

it.each(['bmp', 'jpg', 'webp', 'png'])('probes a five-second still from %s', async ext => {
  const output = path.join(folder, 'image.' + ext)
  run('-i', image.filePath, '-frames:v', '1', output)
  expect(await getMediaInfo(output)).toMatchObject({ isImage: true, hasVideo: true, hasAudio: false, duration: 5, width: 160, height: 96 })
})

it('builds a cached strip from one downsampled image', async () => {
  const request = { video: { frames: 12, height: 72 } }
  const first = await getTimelinePreviews(image.filePath, request)
  const second = await getTimelinePreviews(image.filePath, request)
  expect(first.videoStripPath).toBe(second.videoStripPath)
  const info = await getMediaInfo(first.videoStripPath!)
  expect(info).toMatchObject({ width: 120 * 12, height: 72, isImage: true })
})

it('retains the chosen image duration and motionless output to the end', async () => {
  const filePath = path.join(folder, 'bright.png')
  run('-f', 'lavfi', '-i', 'color=white:s=160x96', '-frames:v', '1', '-update', '1', filePath)
  const bright = { ...image, filePath, mediaInfo: await getMediaInfo(filePath) }
  const speed: MediaOperation = { id: 'speed', type: 'speed', enabled: true, params: { rate: 0.25 } }
  const out = opts('slowed')
  await startTimelineExport([bright], { i: [speed] }, out, win)
  const meta = await probe(out.outputPath)
  expect(Number((meta.format as { duration: string }).duration)).toBeCloseTo(20, 1)
  expect(sample(out.outputPath, 19.95)[0]).toBeGreaterThan(200)
})

it.each(['mosaic', 'blur'] as const)('applies %s only within the normalized mask', async mode => {
  const filePath = path.join(folder, 'checker-' + mode + '.png')
  run('-f', 'lavfi', '-i', "nullsrc=s=160x96,geq=lum='if(mod(floor(X/4)+floor(Y/4),2),235,16)':cb=128:cr=128",
    '-frames:v', '1', '-update', '1', filePath)
  const clip = { ...image, filePath, mediaInfo: await getMediaInfo(filePath) }
  const out = opts(mode)
  await startTimelineExport([clip], { i: [trim, operation(mode)] }, out, win)
  const frame = sample(out.outputPath, 0.7)
  expect(frame.length).toBe(160 * 96)
  function contrast(x: number) {
    let sum = 0
    for (let j = 16; j < 80; j++) for (let i = 16; i < 64; i++) sum += Math.abs(frame[j * 160 + i + x] - 128)
    return sum / (64 * 48)
  }
  expect(contrast(0)).toBeLessThan(30)
  expect(contrast(80)).toBeGreaterThan(100)
})

it('compiles a valid odd-sized edge mask in the standalone path', () => {
  const op = operation('mosaic')
  Object.assign(op.params, { x: 99, y: 99, width: 1, height: 1 })
  const filter = privacyFilter([op], 2)!
  run('-f', 'lavfi', '-i', 'testsrc=size=127x97:duration=0.1', '-vf', filter, '-f', 'null', '-')
  expect(privacyFilter([{ ...op, enabled: false }], 2)).toBeNull()
})

it.each(['mosaic', 'blur'] as const)('keeps translucent artwork at its original opacity through %s', mode => {
  const filter = privacyFilter([operation(mode)], 0)
  const alpha = run('-f', 'lavfi', '-i', 'color=white@0.4:s=160x96:d=0.1,format=rgba',
    '-vf', filter + ',alphaextract', '-frames:v', '1', '-f', 'rawvideo', 'pipe:1')
  expect(alpha).toHaveLength(160 * 96)
  expect(alpha.every(value => value === 102)).toBe(true)
})

it('preserves an image alpha channel above a moving video track', async () => {
  const bg = path.join(folder, 'video-source.mp4')
  const fg = path.join(folder, 'white-rectangle.png')
  run('-f', 'lavfi', '-i', 'testsrc2=size=160x96:r=30:d=1', '-c:v', 'libx264', bg)
  run('-f', 'lavfi', '-i', 'color=white:s=80x96,format=rgba,pad=160:96:0:0:color=black@0', '-frames:v', '1', '-update', '1', fg)
  const video: TimelineClip = { ...image, id: 'video', groupId: 'video', duration: 1, filePath: bg, mediaInfo: await getMediaInfo(bg) }
  const sticker: TimelineClip = { ...image, trackIndex: 1, filePath: fg, mediaInfo: await getMediaInfo(fg) }
  const out = opts('sticker')
  await startTimelineExport([video, sticker], { i: [trim] }, out, win)
  const raw = sample(bg, 0.4)
  const composed = sample(out.outputPath, 0.4)
  expect(raw).toHaveLength(composed.length)
  const left: number[] = [], rightErrors: number[] = []
  for (let px = 0; px < composed.length; px++) {
    if (px % 160 < 72) left.push(composed[px])
    if (px % 160 > 88) rightErrors.push(Math.abs(composed[px] - raw[px]))
  }
  expect(left.filter(x => x > 225).length).toBeGreaterThan(left.length * 0.95)
  expect(rightErrors.reduce((a, b) => a + b, 0) / rightErrors.length).toBeLessThan(12)
})

it.each(['none', 'soft', 'burn_in'] as const)('keeps titles visible with %s captions and clips an image in time', async mode => {
  const out = { ...opts(mode), subtitleMode: mode }
  const speech: SubtitleCue = { id: 'speech', text: 'Speech', startTime: 0.1, endTime: 0.9 }
  await startTimelineExport([image], { i: [trim] }, out, win, [], [], [title, speech],
    { ...DEFAULT_SUBTITLE_STYLE, fontFamily: 'Arial', fontSize: 16, marginV: 4 })
  const meta = await probe(out.outputPath)
  expect(Number((meta.format as { duration: string }).duration)).toBeCloseTo(1, 1)
  const top = sample(out.outputPath, 0.5).subarray(0, 160 * 48)
  expect(top.filter(v => v > 110).length).toBeGreaterThan(24)
  expect(sample(out.outputPath, 0.94).filter(v => v > 110).length).toBe(0)
  if (mode === 'soft') {
    const text = run('-i', out.outputPath, '-map', '0:s', '-f', 'srt', 'pipe:1').toString()
    expect(text).toContain('Speech')
    expect(text).not.toContain('Title')
  }
})

it('renders an independently positioned title with its own opaque background color', async () => {
  const out = opts('title-style')
  const cue = { ...title, title: { ...title.title!, backgroundColor: '#FF0000', backgroundOpacity: 100 } }
  await startTimelineExport([image], { i: [trim] }, out, win, [], [], [cue],
    { ...DEFAULT_SUBTITLE_STYLE, fontFamily: 'Arial', backgroundOpacity: 0 })
  const frame = run('-ss', '0.5', '-i', out.outputPath, '-frames:v', '1', '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1')
  let red = 0
  let sumX = 0
  let sumY = 0
  for (let offset = 0; offset < frame.length; offset += 3) {
    if (frame[offset] > 150 && frame[offset + 1] < 80 && frame[offset + 2] < 80) {
      sumX += (offset / 3) % 160
      sumY += Math.floor(offset / (160 * 3))
      red++
    }
  }
  expect(red).toBeGreaterThan(100)
  expect(Math.abs(sumX / red - 80)).toBeLessThan(8)
  expect(Math.abs(sumY / red - 24)).toBeLessThan(8)
})

const cropOp = (x: number, y: number, width: number, height: number): MediaOperation => ({
  id: 'crop', enabled: true, type: 'crop', params: { x, y, width, height }
})
const canvasAt = (width: number, height: number) => ({
  canvas: { width, height, preset: 'custom' as const, backgroundColor: '#000000' }, frameRate: 30
})

it.each([true, false])('exports the requested video region and retains audio with match canvas = %s', async match => {
  const filePath = path.join(folder, 'crop-' + match + '.mp4')
  run('-f', 'lavfi', '-i', 'color=black:s=160x96:r=30:d=1,drawbox=x=80:y=0:w=80:h=96:color=white:t=fill',
    '-f', 'lavfi', '-i', 'sine=duration=1', '-c:v', 'libx264', '-c:a', 'aac', filePath)
  const clip = { ...image, filePath, duration: 1, embeddedAudioEnabled: true, mediaInfo: await getMediaInfo(filePath) }
  const out = { ...opts('kept-' + match), projectSettings: match ? canvasAt(80, 96) : undefined }
  await startTimelineExport([clip], { i: [cropOp(80, 0, 80, 96)] }, out, win)
  const info = await getMediaInfo(out.outputPath)
  expect(info).toMatchObject({ width: match ? 80 : 160, height: 96, hasAudio: true })
  expect(info.duration).toBeCloseTo(1, 1)
  const frame = sample(out.outputPath, 0.5)
  expect(frame[info.width * 48 + info.width / 2]).toBeGreaterThan(240)
  for (const pixel of [frame[info.width * 48 + 4], frame[info.width * 49 - 5]]) {
    expect(Math.abs(pixel - (match ? 255 : 0))).toBeLessThan(10)
  }
})

it('keeps source-relative privacy effects aligned before an off-center crop', async () => {
  const filePath = path.join(folder, 'crop-mask.png')
  run('-f', 'lavfi', '-i', "nullsrc=s=160x96,geq=lum='if(mod(floor(X/4)+floor(Y/4),2),235,16)':cb=128:cr=128",
    '-frames:v', '1', '-update', '1', filePath)
  const clip = { ...image, filePath, mediaInfo: await getMediaInfo(filePath) }
  const out = { ...opts('cropped-mask'), projectSettings: canvasAt(96, 96) }
  await startTimelineExport([clip], { i: [trim, cropOp(16, 0, 96, 96), operation('blur')] }, out, win)
  const frame = sample(out.outputPath, 0.5)
  expect(frame).toHaveLength(96 * 96)
  // Original x=80 becomes x=64. A post-crop blur would stop at x=48.
  for (let y = 16; y < 80; y++) {
    expect(Math.abs(frame[96 * y + 56] - 128)).toBeLessThan(40)
    expect(Math.abs(frame[96 * y + 83] - 128)).toBeGreaterThan(90)
  }
})

it('retains exact odd source offsets and alpha at the bottom-right edge', async () => {
  const { cropFilter } = await import('./crop-filter')
  const crop = cropOp(11, 7, 117, 89)
  const size = { width: 128, height: 96 }
  const filter = cropFilter([crop], size)!
  const pixels = run('-f', 'lavfi', '-i', 'color=black@0:s=128x96,format=rgba,drawbox=x=11:y=7:w=1:h=1:color=white@1:t=fill:replace=1',
    '-vf', filter + ',alphaextract', '-frames:v', '1', '-f', 'rawvideo', 'pipe:1')
  expect(pixels).toHaveLength(117 * 89)
  expect(pixels[0]).toBe(255)
  expect(pixels.subarray(1).every(v => !v)).toBe(true)
  expect(cropFilter([{ ...crop, enabled: false }], size)).toBeNull()
  expect(() => cropFilter([crop], { ...size, width: 127 })).toThrow()
})
