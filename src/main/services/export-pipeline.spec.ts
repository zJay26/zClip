// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import type { ChildProcess } from 'node:child_process'
import { IPC_CHANNELS, type ExportOptions, type ExportProgress, type TimelineClip } from '../../shared/types'
import { buildTimelineFFmpegArgs, cancelExport, describeExportPipeline, startExport, startTimelineExport } from './export-service'
import { resolveExportEncodingOptions } from './export-quality'
import { detectPreferredH264Encoder, type H264EncoderKind } from './hardware-encoder'
import { probe, runFFmpeg } from './ffmpeg'

vi.mock('./hardware-encoder', async (original) => ({
  ...await original<typeof import('./hardware-encoder')>(), detectPreferredH264Encoder: vi.fn()
}))
vi.mock('./ffmpeg', async (original) => ({
  ...await original<typeof import('./ffmpeg')>(), runFFmpeg: vi.fn(), probe: vi.fn(), terminateProcess: vi.fn()
}))

const source: TimelineClip = {
  id: 'v', groupId: 'group', track: 'video', trackIndex: 0, startTime: 0, duration: 6, filePath: '/input.mp4',
  mediaInfo: { filePath: '/input.mp4', duration: 6, hasVideo: true, hasAudio: true, videoCodec: 'h264', fps: 30,
    pixelFormat: 'yuv420p', rotation: 0, sampleAspectRatio: '1:1', isVariableFrameRate: false, width: 640,
    height: 360, audioCodec: 'aac', sampleRate: 48000, fileSize: 1024 }
}
const linked: TimelineClip = { ...source, id: 'sound', track: 'audio' }
const options: ExportOptions = { format: 'mp4', resolution: 'original', quality: 'medium', outputPath: 'output.mp4' }
const encoding = resolveExportEncodingOptions(options)

describe('timeline hardware routing', () => {
  it.each([['nvenc', 'cuda'], ['qsv', 'qsv'], ...(process.platform === 'win32' ? [['amf', 'd3d11va'] as const] : [])] as const)(
    'routes a trimmed H.264 picture and its independent audio through %s', (encoder, decoder) => {
      const video = { ...source, trimBoundStart: 1, trimBoundEnd: 3 }
      const audio = { ...linked, trimBoundStart: 1, trimBoundEnd: 3 }
      const args = buildTimelineFFmpegArgs([video, audio], {}, 'out.mp4', { w: 640, h: 360 }, 2, [],
        [{ id: 'af', clipId: audio.id, kind: 'out', startOffset: 1, endOffset: 2 }], encoding, 'mp4',
        undefined, undefined, undefined, encoder)
      const graph = args[args.indexOf('-filter_complex') + 1]
      expect(args.indexOf('-hwaccel')).toBeLessThan(args.indexOf('-i'))
      expect(args[args.indexOf('-ss') + 1]).toBe('1.000000')
      expect(graph).toMatch(/trim=start=0:end=2,setpts=PTS-STARTPTS,fps=30,setsar=1/)
      expect(graph).toContain('afade=t=out')
      expect(graph).not.toMatch(/scale=|format=yuv420p|overlay=|hwdownload/)
      expect(graph).toContain('format=' + (decoder === 'd3d11va' ? 'd3d11' : decoder))
      expect(describeExportPipeline(args, 'video', 'mp4')).toMatchObject({ encoder: 'h264_' + encoder, decoder, pixelFilters: false })
    })

  it.each([
    { pixelFormat: undefined }, { pixelFormat: 'yuv420p10le' }, { rotation: 90 as const },
    { sampleAspectRatio: '4:3' }, { isVariableFrameRate: true }, { videoCodec: 'hevc' }
  ])('keeps the compatibility graph for %o', (metadata) => {
    const clip = { ...source, mediaInfo: { ...source.mediaInfo, ...metadata } }
    const args = buildTimelineFFmpegArgs([clip], {}, 'out.mp4', { w: 640, h: 360 }, 6, [], [], encoding,
      'mp4', undefined, undefined, undefined, 'qsv')
    expect(args).not.toContain('-hwaccel')
    expect(args).toContain('h264_qsv')
  })

  it('downloads each video window once before splitting and leaves audio-only inputs alone', () => {
    const upper = { ...source, id: 'upper', trackIndex: 1 }
    const audio = { ...linked, filePath: '/audio.wav', mediaInfo: { ...linked.mediaInfo, hasVideo: false, filePath: '/audio.wav' } }
    const compile = (policy: 'auto' | 'prefer-hardware-decode', encoder: H264EncoderKind, clips = [source, upper, audio]) =>
      buildTimelineFFmpegArgs(clips, {}, 'out.mp4', { w: 640, h: 360 }, 6, [], [], encoding, 'mp4',
        undefined, undefined, undefined, encoder, { mode: 'burn_in', filePath: 'captions.ass' }, undefined, policy)
    const primary = compile('prefer-hardware-decode', 'nvenc')
    const hybridGraph = primary[primary.indexOf('-filter_complex') + 1]
    expect(primary.filter((item) => item === '-hwaccel')).toHaveLength(1)
    expect(primary.indexOf('/audio.wav')).toBeLessThan(primary.indexOf('-hwaccel'))
    expect(hybridGraph).toMatch(/hwdownload,format=nv12\[decoded\d+\];\[decoded\d+\]split=2/)
    expect(hybridGraph).toContain('overlay=')
    expect(hybridGraph).toMatch(/ass=filename=.*?\.ass/)
    const normal = compile('auto', 'nvenc')
    expect(normal).not.toContain('-hwaccel')
    expect(normal[normal.indexOf('-filter_complex') + 1]).toBe(compile('auto', 'software')[normal.indexOf('-filter_complex') + 1])
    expect(compile('prefer-hardware-decode', 'nvenc', [source, { ...upper, mediaInfo: { ...upper.mediaInfo, videoCodec: 'vp9' } }]))
      .not.toContain('-hwaccel')
  })
})

describe('export attempt lifecycle', () => {
  let directory: string
  let outputPath: string
  let failAttempts = 0
  let attempts = 0
  const send = vi.fn()
  const win = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow
  const statuses = (): ExportProgress[] => send.mock.calls
    .filter(([channel, detail]) => channel === IPC_CHANNELS.EXPORT_PROGRESS && detail.starting)
    .map(([, detail]) => detail)
  beforeEach(async () => {
    vi.resetAllMocks()
    failAttempts = 0
    attempts = 0
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-attempts-'))
    outputPath = path.join(directory, 'out.mp4')
    vi.mocked(detectPreferredH264Encoder).mockResolvedValue('nvenc')
    vi.mocked(probe).mockResolvedValue({ streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] })
    vi.mocked(runFFmpeg).mockImplementation((args, _, progress) => {
      const attempt = ++attempts
      return { process: {} as ChildProcess, promise: (async () => {
        await writeFile(args[args.length - 1], String(attempt))
        if (attempt <= failAttempts) throw new Error('simulated FFmpeg failure')
        progress?.({ percent: 100, time: 6, speed: '1x' })
      })() }
    })
  })
  afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

  it.each(['timeline', 'legacy'])('retries decoder then encoder and confirms the final %s route', async (entry) => {
    failAttempts = 2
    if (entry === 'timeline') await startTimelineExport([source], {}, { ...options, outputPath }, win)
    else await startExport(source.mediaInfo, [], { ...options, outputPath }, win)
    expect(statuses().map(({ pipeline }) => [pipeline?.encoder, pipeline?.decoder, pipeline?.reason])).toEqual([
      ['h264_nvenc', 'cuda', undefined], ['h264_nvenc', 'software', 'decode-retry'], ['libx264', 'software', 'encoder-retry']
    ])
    expect(send).toHaveBeenCalledWith(IPC_CHANNELS.EXPORT_COMPLETE, outputPath, statuses()[2].pipeline)
    expect(await readFile(outputPath, 'utf8')).toBe('3')
    expect(await readdir(directory)).toEqual(['out.mp4'])
  })

  it('retains the hardware encoder and the subtitle graph on a decode-only retry', async () => {
    failAttempts = 1
    await startTimelineExport([source], {}, { ...options, outputPath, acceleration: 'prefer-hardware-decode' }, win,
      [], [], [{ id: 'c', text: '字幕', startTime: 1, endTime: 2 }])
    const calls = vi.mocked(runFFmpeg).mock.calls
    expect(calls).toHaveLength(2)
    for (const [args] of calls) expect(args.join(' ')).toMatch(/ass=filename=.*?\.ass/)
    expect(calls[0][3]).toBe(calls[1][3])
    expect(statuses()[1].pipeline).toMatchObject({ encoder: 'h264_nvenc', decoder: 'software', reason: 'decode-retry' })
  })

  it('routes captions from a single-source caller through the same burn-in graph', async () => {
    await startExport(source.mediaInfo, [], { ...options, outputPath }, win,
      [{ id: 'c', text: 'caption', startTime: 1, endTime: 2 }])
    const [args] = vi.mocked(runFFmpeg).mock.calls[0]
    expect(args).not.toContain('-hwaccel')
    expect(args[args.indexOf('-filter_complex') + 1]).toMatch(/ass=filename=.*?\.ass/)
  })

  it('cancels during a retry without starting the software encoder or replacing the destination', async () => {
    await writeFile(outputPath, 'existing')
    failAttempts = 2
    let cancelled: Promise<void> | undefined
    send.mockImplementation((channel, detail) => {
      if (channel === IPC_CHANNELS.EXPORT_PROGRESS && detail.starting && detail.pipeline?.reason === 'decode-retry') {
        cancelled = cancelExport()
      }
    })
    await startTimelineExport([source], {}, { ...options, outputPath }, win)
    await cancelled
    expect(attempts).toBe(2)
    expect(send.mock.calls.some(([channel]) => channel === IPC_CHANNELS.EXPORT_COMPLETE)).toBe(false)
    expect(await readFile(outputPath, 'utf8')).toBe('existing')
    expect(await readdir(directory)).toEqual(['out.mp4'])
  })

  it('distinguishes a failed probe from an explicit CPU export', async () => {
    vi.mocked(detectPreferredH264Encoder).mockResolvedValue('software')
    await startTimelineExport([source], {}, { ...options, outputPath }, win)
    await startTimelineExport([source], {}, { ...options, outputPath, acceleration: 'software' }, win)
    expect(detectPreferredH264Encoder).toHaveBeenCalledTimes(1)
    expect(statuses().map((s) => s.pipeline?.reason)).toEqual(['unavailable', 'software-requested'])
  })

  it('cancels during detection before creating any output', async () => {
    let finish!: (kind: H264EncoderKind) => void
    vi.mocked(detectPreferredH264Encoder).mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const job = startTimelineExport([source], {}, { ...options, outputPath }, win)
    await cancelExport()
    finish('nvenc')
    await job
    expect(runFFmpeg).not.toHaveBeenCalled()
    expect(await readdir(directory)).toEqual([])
  })

  it('preserves the destination when all attempts fail', async () => {
    await writeFile(outputPath, 'existing')
    failAttempts = 3
    await expect(startTimelineExport([source], {}, { ...options, outputPath }, win)).rejects.toThrow()
    expect(await readFile(outputPath, 'utf8')).toBe('existing')
    expect(await readdir(directory)).toEqual(['out.mp4'])
    expect(send.mock.calls.filter(([event]) => event === IPC_CHANNELS.EXPORT_ERROR)).toHaveLength(1)
    expect(send.mock.calls.filter(([event]) => event === IPC_CHANNELS.EXPORT_COMPLETE)).toHaveLength(0)
  })
})

it('keeps crop before composition and avoids direct GPU passthrough even on a source-sized canvas', () => {
  const compile = (enabled: boolean) => buildTimelineFFmpegArgs([source], {
    v: [{ id: 'crop', type: 'crop', enabled, params: { x: 101, y: 18, width: 321, height: 180 } }]
  }, 'out.mp4', { w: 640, h: 360 }, 6, [], [], encoding, 'mp4', undefined, undefined, undefined,
  'nvenc', undefined, undefined, 'prefer-hardware-decode')
  expect(compile(true).join(' ')).toMatch(/hwdownload.*crop=w=321:h=180:x=101:y=18:exact=1,scale=640:360/)
  expect(compile(false).join(' ')).not.toMatch(/crop=|hwdownload/)
})
