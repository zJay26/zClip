// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, stat } from 'fs/promises'
import { spawnSync } from 'child_process'
import os from 'os'
import path from 'path'
import type { BrowserWindow } from 'electron'
import type {
  ExportFormat,
  ExportPipeline,
  MediaInfo,
  MediaOperation,
  QualityPreset,
  TimelineClip,
  TransitionEffectType
} from '../../shared/types'
import { buildFFmpegArgs, getMediaInfo } from './media-engine'
import { resolveExportEncodingOptions } from './export-quality'
import { buildTimelineFFmpegArgs, runExportJob, startExport, startTimelineExport } from './export-service'
import { ffmpegPath, ffprobePath } from './ffmpeg'
import { detectPreferredH264Encoder, getH264EncoderArgs } from './hardware-encoder'
import { IPC_CHANNELS } from '../../shared/types'

import { getTimelineTransitionTiming, transitionTimelineTimeToMediaTime } from '../../shared/transition-utils'

let directory = ''
afterEach(async () => {
  if (directory) await rm(directory, { recursive: true, force: true })
})

describe('bundled FFmpeg', () => {
  it('renders the preview source frames on both sides of a wipe, including excerpts inside the transition', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-motion-'))
    const source = path.join(directory, 'ramp.mkv')
    // Every input frame has a different luminance; sample opposite edges of the wipe.
    const generated = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i',
      'nullsrc=s=64x32:r=20:d=4,geq=lum=20+2*N:cb=128:cr=128', '-c:v', 'ffv1', source])
    expect(generated.status, generated.stderr?.toString()).toBe(0)
    const info = await getMediaInfo(source)
    const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
    const transition = { id: 'wipe', leftClipId: 'left', rightClipId: 'right', type: 'wipeleft' as const,
      startOffset: -0.5, endOffset: 0.5 }
    for (const [hardBounds, speed] of [[false, 1], [true, 1], [true, 2]] as const) {
      const clips: TimelineClip[] = ['left', 'right'].map((id, index) => ({
        id, groupId: id, track: 'video', trackIndex: 0, startTime: index * 2 / speed,
        filePath: source, duration: 4, mediaInfo: info,
        ...(hardBounds ? { trimBoundStart: index * 2, trimBoundEnd: index * 2 + 2 } : {})
      }))
      const ops: Record<string, MediaOperation[]> = Object.fromEntries(clips.map((clip, i) => [clip.id, [
        { id: clip.id, type: 'trim', enabled: true, params: { startTime: i * 2, endTime: i * 2 + 2 } },
        { id: 'speed-' + clip.id, type: 'speed', enabled: true, params: { rate: speed } }
      ]]))
      const timing = getTimelineTransitionTiming(transition, clips, ops)!
      const cut = timing.boundary
      for (const range of [undefined, { startTime: cut - 0.35, endTime: cut - 0.05 }]) {
        const outputPath = path.join(directory, `motion-${hardBounds}-${range ? 'range' : 'full'}.mp4`)
        await startTimelineExport(clips, ops, { format: 'mp4', quality: 'ultra_high', resolution: 'original',
          acceleration: 'software', outputPath, range }, win, [transition])
        const decoded = spawnSync(ffmpegPath, ['-v', 'error', '-i', outputPath,
          '-pix_fmt', 'yuv420p', '-f', 'rawvideo', 'pipe:1'])
        expect(decoded.status, decoded.stderr?.toString()).toBe(0)
        const frameBytes = 64 * 32 * 1.5
        expect(decoded.stdout.length / frameBytes).toBe(range ? 6 : 80 / speed)
        for (const time of (range ? [cut - 0.25, cut - 0.15] : [cut - 0.25, cut, cut + 0.25])) {
          const frame = Math.round((time - (range?.startTime ?? 0)) * 20)
          for (const side of ['left', 'right'] as const) {
            const mediaTime = transitionTimelineTimeToMediaTime(timing, side, time)
            const expected = 20 + 2 * Math.floor(mediaTime * 20 + 1e-6)
            const actual = decoded.stdout[frame * frameBytes + 16 * 64 + (side === 'left' ? 4 : 60)]
            expect(Math.abs(actual - expected), JSON.stringify({ hardBounds, range, time, side, actual, expected })).toBeLessThanOrEqual(3)
          }
        }
      }
    }
  })

  it('burns plain text only inside the rebased range in MP4 and two-pass GIF, and preserves audio-only export', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "zclip-字幕 [test]'"))
    const source = path.join(directory, 'source.mp4')
    const generated = spawnSync(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=20:d=2',
      '-f', 'lavfi', '-i', 'sine=duration=2', '-c:v', 'libx264', '-c:a', 'aac', source
    ], { encoding: 'utf8', timeout: 20_000, windowsHide: true })
    expect(generated.status, generated.stderr).toBe(0)
    const mediaInfo: MediaInfo = { duration: 2, width: 320, height: 180, fps: 20, videoCodec: 'h264',
      audioCodec: 'aac', sampleRate: 44100, fileSize: (await stat(source)).size,
      filePath: source, hasVideo: true, hasAudio: true }
    const clip: TimelineClip = { id: 'v', groupId: 'v', filePath: source, duration: 2,
      startTime: 0, trackIndex: 0, track: 'video', mediaInfo }
    const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
    const cues = [{ id: 'subtitle', text: '{\\an8}中文 100% <tag>\nSecond line: \\N', startTime: 0.75, endTime: 1.25 }]
    for (const format of ['mp4', 'gif', 'wav'] as const) {
      const outputPath = path.join(directory, 'out.' + format)
      // An opaque upper track covers the lower clip during the MP4 sample.
      const clips = format === 'mp4'
        ? [clip, { ...clip, id: 'upper', groupId: 'upper', trackIndex: 1, startTime: 0.85, duration: 0.5, embeddedAudioEnabled: false }]
        : [clip]
      await startTimelineExport(clips, {}, { format, resolution: 'original', quality: 'high',
        gifLoop: 'once', range: { startTime: 0.5, endTime: 1.5 }, outputPath }, win, [], [], cues)
      if (format === 'gif') expect((await readFile(outputPath)).includes('NETSCAPE2.0')).toBe(false)
      if (format === 'wav') {
        const streams = spawnSync(ffprobePath, ['-v', 'error', '-show_entries', 'stream=codec_type',
          '-of', 'csv=p=0', outputPath], { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
        expect(streams.stdout.trim()).toBe('audio')
        continue
      }
      for (const [time, visible] of [[0.1, false], [0.4, true], [0.85, false]] as const) {
        const frame = spawnSync(ffmpegPath, ['-v', 'error', '-i', outputPath, '-ss', String(time),
          '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, timeout: 20_000 })
        expect(frame.status, frame.stderr.toString()).toBe(0)
        expect(frame.stdout.length).toBe(320 * 180)
        expect(frame.stdout.subarray(0, 320 * 90).some((v) => v > 128)).toBe(false)
        expect(frame.stdout.subarray(320 * 90).some((v) => v > 128)).toBe(visible)
      }
    }
  })

  it('honors single-source audio ranges and preserves trailing silence on the timeline', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-audio-range-'))
    const source = path.join(directory, 'source.wav')
    const generated = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', source],
      { encoding: 'utf8', timeout: 20_000, windowsHide: true })
    expect(generated.status, generated.stderr).toBe(0)
    const info = await getMediaInfo(source)
    const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
    const options = { format: 'wav', quality: 'high', resolution: 'original',
      range: { startTime: 0.15, endTime: 0.65 }, outputPath: path.join(directory, 'excerpt.wav') } as const
    await startExport(info, [], options, win)
    expect((await getMediaInfo(options.outputPath)).duration).toBeCloseTo(0.5, 2)
    const videoSource = path.join(directory, 'picture.mp4')
    const video = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=32x32:d=2', '-c:v', 'libx264', videoSource],
      { encoding: 'utf8', timeout: 20_000, windowsHide: true })
    expect(video.status, video.stderr).toBe(0)
    const videoInfo = await getMediaInfo(videoSource)
    const outputPath = path.join(directory, 'padded.wav')
    await startTimelineExport([
      { id: 'music', groupId: 'music', track: 'audio', trackIndex: 0, startTime: 0, duration: info.duration, filePath: source, mediaInfo: info },
      { id: 'picture', groupId: 'picture', track: 'video', trackIndex: 0, startTime: 0, duration: videoInfo.duration, filePath: videoSource, mediaInfo: videoInfo }
    ], {}, { ...options, outputPath, range: undefined }, win)
    expect((await getMediaInfo(outputPath)).duration).toBeCloseTo(2, 2)
    const tail = spawnSync(ffmpegPath, ['-v', 'error', '-ss', '1.5', '-i', outputPath, '-t', '0.1', '-f', 's16le', 'pipe:1'],
      { windowsHide: true, timeout: 20_000 })
    expect(tail.status, tail.stderr?.toString()).toBe(0)
    expect(tail.stdout.length).toBeGreaterThan(1000)
    expect(tail.stdout.every((sample) => sample === 0)).toBe(true)
  })

  it('exports odd-sized video at original resolution on both routes', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-odd-size-'))
    const source = path.join(directory, 'odd.mkv')
    const generated = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i',
      'testsrc=s=65x49:r=10:d=0.2', '-c:v', 'ffv1', '-pix_fmt', 'yuv444p', source],
      { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
    expect(generated.status, generated.stderr).toBe(0)
    const info = await getMediaInfo(source)
    const win = { isDestroyed: () => false, webContents: { send: () => {} } } as unknown as BrowserWindow
    for (const route of ['single', 'timeline']) {
      const options = { format: 'mp4', acceleration: 'software', quality: 'high', resolution: 'original',
        outputPath: path.join(directory, route + '.mp4') } as const
      if (route === 'single') await startExport(info, [], options, win)
      else await startTimelineExport([{ id: 'odd', groupId: 'odd', track: 'video', trackIndex: 0,
        startTime: 0, duration: info.duration, filePath: source, mediaInfo: info }], {}, options, win)
      expect(await getMediaInfo(options.outputPath)).toMatchObject({ width: 66, height: 50 })
    }
  })

  it('can render a small synthetic media file', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-ffmpeg-'))
    const output = path.join(directory, 'smoke.mp4')
    const result = spawnSync(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:d=0.2',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo', '-shortest',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', output
    ], { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
    expect(result.status, result.stderr).toBe(0)
    expect((await stat(output)).size).toBeGreaterThan(0)
  })

  it('exercises both application routes with a real hardware candidate and identifies any driver fallback', async (context) => {
    const encoder = await detectPreferredH264Encoder()
    if (encoder === 'software') {
      context.skip('No usable hardware encoder on this host')
      return
    }
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-hardware-'))
    const source = path.join(directory, 'source.mp4')
    const generated = spawnSync(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=0.5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', source],
    { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
    expect(generated.status, generated.stderr).toBe(0)
    const mediaInfo = await getMediaInfo(source)
    const clip: TimelineClip = { id: 'v', groupId: 'v', filePath: source, startTime: 0, duration: 0.5,
      track: 'video', trackIndex: 0, mediaInfo }
    for (const route of ['single', 'timeline']) {
      const outputPath = path.join(directory, route + '.mp4')
      const options = { format: 'mp4', quality: 'medium', resolution: 'original', outputPath } as const
      const attempts: ExportPipeline[] = []
      const completed: ExportPipeline[] = []
      const win = { isDestroyed: () => false, webContents: {
        send: (channel: string, detail: { starting?: boolean; pipeline?: ExportPipeline }, final?: ExportPipeline) => {
          if (channel === IPC_CHANNELS.EXPORT_PROGRESS && detail.starting && detail.pipeline) attempts.push(detail.pipeline)
          if (channel === IPC_CHANNELS.EXPORT_COMPLETE && final) completed.push(final)
        }
      } } as unknown as BrowserWindow
      if (route === 'single') await startExport(mediaInfo, [], options, win)
      else await startTimelineExport([clip], {}, options, win)
      expect(attempts[0].encoder).toBe('h264_' + encoder)
      expect(completed).toEqual(attempts.slice(-1))
      if (completed[0].encoder === 'libx264') expect(completed[0].reason).toBe('encoder-retry')
      expect(await getMediaInfo(outputPath)).toMatchObject({ width: 640, height: 360, videoCodec: 'h264', fps: 30 })
    }
  }, 60_000)

  it('retains the same picture and audio timing when identity pixel filters are elided', async () => {
    // On CPU-only CI, execute the two real filter graphs with the same software codec.
    // This compares frames and audio samples, independently of driver/encoder testing.
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-timing-'))
    const input = path.join(directory, 'pattern.mp4')
    const exec = (args: string[]): string => {
      const result = spawnSync(ffmpegPath, ['-loglevel', 'error', ...args], { windowsHide: true, encoding: 'utf8', timeout: 20_000 })
      expect(result.status, result.stderr).toBe(0)
      return result.stdout
    }
    exec(['-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=2', '-f', 'lavfi', '-i', 'sine=duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', input])
    const clip: TimelineClip = { id: 'one', groupId: 'one', filePath: input, track: 'video', trackIndex: 0,
      startTime: 0, duration: 2, trimBoundStart: 0.267, trimBoundEnd: 1.767,
      mediaInfo: { filePath: input, width: 320, height: 180, duration: 2, fps: 30, videoCodec: 'h264',
        pixelFormat: 'yuv420p', sampleAspectRatio: '1:1', isVariableFrameRate: false, rotation: 0,
        hasVideo: true, hasAudio: true, audioCodec: 'aac', sampleRate: 44100, fileSize: 1 } }
    const hashes = []
    for (const encoder of ['software', 'nvenc'] as const) {
      const output = path.join(directory, encoder + '.mp4')
      const encoding = resolveExportEncodingOptions({ format: 'mp4', quality: 'medium', resolution: 'original', outputPath: output })
      const args = buildTimelineFFmpegArgs([clip], {}, output, { w: 320, h: 180 }, 1.5, [], [], encoding,
        'mp4', undefined, { canvas: { preset: 'source', width: 320, height: 180, backgroundColor: '#000000' },
          frameRate: 24 }, undefined, encoder)
      if (encoder === 'nvenc') {
        expect(args).toContain('-hwaccel')
        args.splice(args.indexOf('-hwaccel'), 4)
        const graph = args.indexOf('-filter_complex') + 1
        expect(args[graph]).toContain('format=cuda')
        args[graph] = args[graph].replace('format=cuda', 'format=yuv420p')
        args.splice(args.indexOf('-c:v'), getH264EncoderArgs(encoder, encoding, true).length,
          ...getH264EncoderArgs('software', encoding))
      }
      exec(args)
      hashes.push(exec(['-i', output, '-map', '0:v:0', '-map', '0:a:0', '-f', 'framemd5', '-']))
    }
    expect(hashes[0]).toContain('#media_type 1: audio')
    expect(hashes[1]).toBe(hashes[0])
  })

  it('retries the same export with software arguments after an encoder failure', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-encoder-fallback-'))
    const output = path.join(directory, 'fallback.mp4')
    const primary = [
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=0.2',
      '-c:v', 'zclip_missing_encoder', output
    ]
    const fallback = [
      '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=30:d=0.2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', output
    ]
    const events: string[] = []
    const win = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string) => events.push(channel)
      }
    } as unknown as BrowserWindow

    await runExportJob(primary, 0.2, output, win, 'video', 'mp4', {
      fallbackArgs: fallback
    })

    expect((await stat(output)).size).toBeGreaterThan(0)
    expect(events).toContain(IPC_CHANNELS.EXPORT_COMPLETE)
    expect(events).not.toContain(IPC_CHANNELS.EXPORT_ERROR)
  }, 30_000)

  it('orchestrates a bounded two-pass GIF export and cleans its palette', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-gif-prepass-'))
    const source = path.join(directory, 'source.mp4')
    const palettePath = path.join(directory, 'palette.png')
    const output = path.join(directory, 'two-pass.gif')
    const generated = spawnSync(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=20:d=0.5',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', source
    ], { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
    expect(generated.status, generated.stderr).toBe(0)
    const mediaInfo: MediaInfo = {
      duration: 0.5,
      width: 160,
      height: 90,
      fps: 20,
      videoCodec: 'h264',
      audioCodec: '',
      sampleRate: 0,
      fileSize: (await stat(source)).size,
      filePath: source,
      hasVideo: true,
      hasAudio: false
    }
    const encoding = resolveExportEncodingOptions({
      format: 'gif', quality: 'medium', resolution: 'original', outputPath: output
    })
    const paletteArgs = buildFFmpegArgs(source, palettePath, [], mediaInfo, {
      ...encoding,
      format: 'gif',
      gifPalettePass: { mode: 'generate', palettePath }
    })
    const renderArgs = buildFFmpegArgs(source, output, [], mediaInfo, {
      ...encoding,
      format: 'gif',
      gifPalettePass: { mode: 'use', palettePath }
    })
    const progress: number[] = []
    const win = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: unknown) => {
          if (channel === IPC_CHANNELS.EXPORT_PROGRESS) {
            progress.push((payload as { percent: number }).percent)
          }
        }
      }
    } as unknown as BrowserWindow

    await runExportJob(renderArgs, 0.5, output, win, 'video', 'gif', {
      prepass: { args: paletteArgs, duration: 0.5, outputPath: palettePath, progressWeight: 35 },
      cleanupPaths: [palettePath]
    })

    expect((await stat(output)).size).toBeGreaterThan(0)
    expect(await stat(palettePath).then(() => true).catch(() => false)).toBe(false)
    expect(progress.some((percent) => percent >= 35)).toBe(true)
    expect(progress[progress.length - 1]).toBe(100)
  }, 30_000)

  it('keeps accurate frames when a normal timeline input is seeked before decoding', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-input-seek-'))
    const source = path.join(directory, 'red-then-blue.mp4')
    const output = path.join(directory, 'blue-only.mp4')
    const generated = spawnSync(ffmpegPath, [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=160x90:r=30:d=1',
      '-f', 'lavfi', '-i', 'color=c=blue:s=160x90:r=30:d=1',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map', '[v]', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', source
    ], { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
    expect(generated.status, generated.stderr).toBe(0)
    const mediaInfo: MediaInfo = {
      duration: 2,
      width: 160,
      height: 90,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: '',
      sampleRate: 0,
      fileSize: (await stat(source)).size,
      filePath: source,
      hasVideo: true,
      hasAudio: false
    }
    const clip: TimelineClip = {
      id: 'late', groupId: 'late', filePath: source, startTime: 0, duration: 2,
      trimBoundStart: 1, trimBoundEnd: 2, track: 'video', trackIndex: 0, mediaInfo
    }
    const args = buildTimelineFFmpegArgs(
      [clip],
      { late: [{ id: 'trim', type: 'trim', enabled: true, params: { startTime: 1, endTime: 2 } }] },
      output,
      { w: 160, h: 90 },
      1,
      [],
      [],
      resolveExportEncodingOptions({
        format: 'mp4', quality: 'low', resolution: 'original', outputPath: output
      }),
      'mp4'
    )
    expect(args).toEqual(expect.arrayContaining(['-ss', '1.000000', '-t', '1.000000']))
    const rendered = spawnSync(ffmpegPath, args, {
      encoding: 'utf8', windowsHide: true, timeout: 20_000
    })
    expect(rendered.status, rendered.stderr).toBe(0)
    const sampled = spawnSync(ffmpegPath, [
      '-v', 'error', '-ss', '0.25', '-i', output,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
    ], { encoding: null, windowsHide: true, timeout: 10_000 })
    expect(sampled.status, sampled.stderr?.toString()).toBe(0)
    const pixels = sampled.stdout as Buffer
    let red = 0
    let blue = 0
    for (let offset = 0; offset + 2 < pixels.length; offset += 3) {
      red += pixels[offset]
      blue += pixels[offset + 2]
    }
    expect(blue).toBeGreaterThan(red * 3)
  }, 30_000)

  it('accepts generated quality arguments for every export format', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-quality-'))
    const source = path.join(directory, 'source.mkv')
    const sourceResult = spawnSync(ffmpegPath, [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=0.3',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.3',
      '-shortest',
      '-c:v', 'libx264',
      '-c:a', 'pcm_s16le',
      source
    ], { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
    expect(sourceResult.status, sourceResult.stderr).toBe(0)

    const mediaInfo: MediaInfo = {
      duration: 0.3,
      width: 160,
      height: 90,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: 'pcm_s16le',
      sampleRate: 48_000,
      fileSize: (await stat(source)).size,
      filePath: source,
      hasVideo: true,
      hasAudio: true
    }
    const cases: Array<[ExportFormat, QualityPreset]> = [
      ['mp4', 'high'],
      ['mov', 'low'],
      ['mkv', 'ultra_high'],
      ['webm', 'ultra_low'],
      ['gif', 'ultra_high'],
      ['webp', 'ultra_high'],
      ['mp3', 'ultra_high'],
      ['wav', 'ultra_high'],
      ['flac', 'ultra_high'],
      ['aac', 'ultra_low'],
      ['opus', 'high']
    ]

    for (const [format, quality] of cases) {
      const output = path.join(directory, `quality-${quality}.${format}`)
      const encoding = resolveExportEncodingOptions({
        format,
        quality,
        resolution: 'original',
        outputPath: output
      })
      const args = buildFFmpegArgs(source, output, [], mediaInfo, {
        ...encoding,
        format,
        resolution: null,
        gifLoop: 'once'
      })
      const result = spawnSync(ffmpegPath, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 20_000
      })
      expect(result.status, `${format}: ${result.stderr}`).toBe(0)
      expect((await stat(output)).size, format).toBeGreaterThan(0)
      if (format === 'gif') expect((await readFile(output)).includes('NETSCAPE2.0')).toBe(false)
      const inspected = spawnSync(ffprobePath, [
        '-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', output
      ], { encoding: 'utf8', windowsHide: true, timeout: 10_000 })
      expect(inspected.status, `${format}: ${inspected.stderr}`).toBe(0)
      const streamTypes = (JSON.parse(inspected.stdout) as {
        streams?: Array<{ codec_type?: string }>
      }).streams?.map((stream) => stream.codec_type) ?? []
      if (['mp3', 'wav', 'flac', 'aac', 'opus'].includes(format)) {
        expect(streamTypes, format).toContain('audio')
      } else {
        expect(streamTypes, format).toContain('video')
        if (format !== 'gif' && format !== 'webp') expect(streamTypes, format).toContain('audio')
      }
    }

    const adjustedOutput = path.join(directory, 'adjusted.mp4')
    const adjustedArgs = buildFFmpegArgs(source, adjustedOutput, [
      { id: 'speed', type: 'speed', enabled: true, params: { rate: 1.25 } },
      { id: 'pitch', type: 'pitch', enabled: true, params: { percent: 125 } },
      { id: 'volume', type: 'volume', enabled: true, params: { percent: 150 } }
    ], mediaInfo, {
      ...resolveExportEncodingOptions({
        format: 'mp4', quality: 'low', resolution: 'original', outputPath: adjustedOutput
      }),
      format: 'mp4'
    })
    const adjusted = spawnSync(ffmpegPath, adjustedArgs, {
      encoding: 'utf8', windowsHide: true, timeout: 20_000
    })
    expect(adjusted.status, adjusted.stderr).toBe(0)
    expect((await stat(adjustedOutput)).size).toBeGreaterThan(0)
  }, 30_000)

  it('renders GIF and WebP timelines from independently seeked clips of one source', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-animated-timeline-'))
    const source = path.join(directory, 'source.mp4')
    const generated = spawnSync(ffmpegPath, [
      '-y', '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=20:d=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', source
    ], { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
    expect(generated.status, generated.stderr).toBe(0)

    const mediaInfo: MediaInfo = {
      duration: 2,
      width: 160,
      height: 90,
      fps: 20,
      videoCodec: 'h264',
      audioCodec: '',
      sampleRate: 0,
      fileSize: (await stat(source)).size,
      filePath: source,
      hasVideo: true,
      hasAudio: false
    }
    const clips: TimelineClip[] = [
      {
        id: 'first', groupId: 'first', filePath: source, startTime: 0, duration: 2,
        trimBoundStart: 0, trimBoundEnd: 1, track: 'video', trackIndex: 0, mediaInfo
      },
      {
        id: 'second', groupId: 'second', filePath: source, startTime: 1, duration: 2,
        trimBoundStart: 1, trimBoundEnd: 2, track: 'video', trackIndex: 0, mediaInfo
      }
    ]
    const operations: Record<string, MediaOperation[]> = Object.fromEntries(clips.map((clip) => [
      clip.id,
      [
        { id: `${clip.id}-trim`, type: 'trim', enabled: true, params: { startTime: 0, endTime: 2 } },
        { id: `${clip.id}-speed`, type: 'speed', enabled: true, params: { rate: 1 } }
      ]
    ]))
    for (const format of ['gif', 'webp'] as const) {
      const output = path.join(directory, `timeline.${format}`)
      const palettePath = path.join(directory, 'timeline-palette.png')
      const encoding = resolveExportEncodingOptions({
        format, quality: 'low', resolution: 'original', outputPath: output
      })
      if (format === 'gif') {
        const paletteArgs = buildTimelineFFmpegArgs(
          clips,
          operations,
          palettePath,
          { w: 160, h: 90 },
          2,
          [],
          [],
          encoding,
          format,
          'infinite',
          { canvas: { preset: 'source', width: 160, height: 90, backgroundColor: '#000000' }, frameRate: 20 },
          { mode: 'generate', palettePath }
        )
        const generatedPalette = spawnSync(ffmpegPath, paletteArgs, {
          encoding: 'utf8', windowsHide: true, timeout: 20_000
        })
        expect(generatedPalette.status, generatedPalette.stderr).toBe(0)
        expect((await stat(palettePath)).size).toBeGreaterThan(0)
      }
      const args = buildTimelineFFmpegArgs(
        clips,
        operations,
        output,
        { w: 160, h: 90 },
        2,
        [],
        [],
        encoding,
        format,
        'infinite',
        { canvas: { preset: 'source', width: 160, height: 90, backgroundColor: '#000000' }, frameRate: 20 },
        format === 'gif' ? { mode: 'use', palettePath } : undefined
      )

      expect(args.filter((item) => item === '-i'), format).toHaveLength(format === 'gif' ? 3 : 2)
      expect(args[args.indexOf('-filter_complex') + 1], format).not.toContain('split=2')
      const rendered = spawnSync(ffmpegPath, args, {
        encoding: 'utf8', windowsHide: true, timeout: 20_000
      })
      expect(rendered.status, `${format}: ${rendered.stderr}`).toBe(0)
      const bytes = await readFile(output)
      if (format === 'webp') {
        expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
        expect(bytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
        expect(bytes.toString('latin1').match(/ANMF/g)?.length ?? 0).toBeGreaterThan(5)
      } else {
        expect(bytes.subarray(0, 3).toString('ascii')).toBe('GIF')
        const inspected = spawnSync(ffprobePath, [
          '-v', 'error', '-count_frames', '-select_streams', 'v:0',
          '-show_entries', 'stream=nb_read_frames', '-of', 'default=nw=1:nk=1', output
        ], { encoding: 'utf8', windowsHide: true, timeout: 10_000 })
        expect(inspected.status, inspected.stderr).toBe(0)
        expect(Number(inspected.stdout.trim())).toBeGreaterThan(5)
      }
    }
  }, 30_000)

  it('renders every timeline transition with the requested geometry and frame rate', async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-transitions-'))
    const sources = [path.join(directory, 'red.mp4'), path.join(directory, 'blue.mp4')]
    for (let index = 0; index < sources.length; index += 1) {
      const color = index === 0 ? 'red' : 'blue'
      const generated = spawnSync(ffmpegPath, [
        '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=30:d=1`,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', sources[index]
      ], { encoding: 'utf8', windowsHide: true, timeout: 20_000 })
      expect(generated.status, generated.stderr).toBe(0)
    }

    const makeInfo = (filePath: string): MediaInfo => ({
      duration: 1,
      width: 160,
      height: 90,
      fps: 30,
      videoCodec: 'h264',
      audioCodec: '',
      sampleRate: 0,
      fileSize: 1,
      filePath,
      hasVideo: true,
      hasAudio: false
    })
    const clips: TimelineClip[] = sources.map((filePath, index) => ({
      id: index === 0 ? 'left' : 'right',
      groupId: index === 0 ? 'left-group' : 'right-group',
      filePath,
      startTime: index,
      duration: 1,
      track: 'video',
      trackIndex: 0,
      mediaInfo: makeInfo(filePath)
    }))
    const operations: Record<string, MediaOperation[]> = Object.fromEntries(clips.map((clip) => [
      clip.id,
      [
        { id: `${clip.id}-trim`, type: 'trim', enabled: true, params: { startTime: 0, endTime: 1 } },
        { id: `${clip.id}-speed`, type: 'speed', enabled: true, params: { rate: 1 } }
      ]
    ]))
    const transitionTypes: TransitionEffectType[] = [
      'crossfade', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'slideleft', 'slideright'
    ]

    for (const transitionType of transitionTypes) {
      const output = path.join(directory, `${transitionType}.mp4`)
      const args = buildTimelineFFmpegArgs(
        clips,
        operations,
        output,
        { w: 160, h: 90 },
        2,
        [{
          id: transitionType,
          type: transitionType,
          leftClipId: 'left',
          rightClipId: 'right',
          startOffset: -0.25,
          endOffset: 0.25
        }],
        [],
        resolveExportEncodingOptions({
          format: 'mp4', quality: 'low', resolution: 'original', outputPath: output
        }),
        'mp4',
        undefined,
        {
          canvas: { preset: 'source', width: 160, height: 90, backgroundColor: '#000000' },
          frameRate: 30
        }
      )
      const rendered = spawnSync(ffmpegPath, args, {
        encoding: 'utf8', windowsHide: true, timeout: 20_000
      })
      expect(rendered.status, `${transitionType}: ${rendered.stderr}`).toBe(0)
      const inspected = spawnSync(ffprobePath, [
        '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,r_frame_rate,pix_fmt:format=duration',
        '-of', 'json', output
      ], { encoding: 'utf8', windowsHide: true, timeout: 10_000 })
      expect(inspected.status, inspected.stderr).toBe(0)
      const metadata = JSON.parse(inspected.stdout) as {
        streams: Array<{ width: number; height: number; r_frame_rate: string; pix_fmt: string }>
        format: { duration: string }
      }
      expect(metadata.streams[0]).toMatchObject({
        width: 160,
        height: 90,
        r_frame_rate: '30/1',
        pix_fmt: 'yuv420p'
      })
      expect(Number(metadata.format.duration)).toBeCloseTo(2, 1)

      if (transitionType === 'crossfade') {
        const sampled = spawnSync(ffmpegPath, [
          '-v', 'error', '-ss', '0.95', '-i', output,
          '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'
        ], { encoding: null, windowsHide: true, timeout: 10_000 })
        expect(sampled.status, sampled.stderr?.toString()).toBe(0)
        const pixels = sampled.stdout as Buffer
        let red = 0
        let blue = 0
        const pixelCount = Math.max(1, Math.floor(pixels.length / 3))
        for (let offset = 0; offset + 2 < pixels.length; offset += 3) {
          red += pixels[offset]
          blue += pixels[offset + 2]
        }
        // Both sources must be visible before the cut. The previous compiler
        // faded the left clip toward black and did not overlap the right clip.
        const averageRed = red / pixelCount
        const averageBlue = blue / pixelCount
        expect(averageRed).toBeGreaterThan(70)
        expect(averageBlue).toBeGreaterThan(70)
        // A linear red/blue mix stays bright. Fading both sources' alpha
        // simultaneously would leak black from the canvas and fail this sum.
        expect(averageRed + averageBlue).toBeGreaterThan(220)
      }
    }
  }, 60_000)
})
