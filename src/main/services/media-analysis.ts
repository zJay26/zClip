import { app } from 'electron'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  AgentClipSummary, TimelineMappedInterval, SilenceOptions, SilenceDetectionResult, LoudnessOptions,
  LoudnessAnalysisResult, SceneOptions, SceneDetectionResult, FrameOptions, ExtractFramesResult
} from '../../shared/agent-types'
import { mapMediaTimeToTimeline, mapMediaIntervalToTimeline } from '../../shared/transcript-timing'
import { ffmpegPath } from './ffmpeg'
import { getMediaInfo } from './media-engine'
import { scheduleCacheEnforcement, touchCacheFile } from './cache-manager'

type Cancellable<T> = T & { signal?: AbortSignal }

export { mapMediaTimeToTimeline, mapMediaIntervalToTimeline } from '../../shared/transcript-timing'

function bounded(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Expected a finite analysis parameter')
  return Math.min(max, Math.max(min, value))
}

function ffmpeg(args: string[], signal: AbortSignal): Promise<{ stdout: Buffer; stderr: string }> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath, ['-nostdin', '-hide_banner', '-nostats', ...args], {
      windowsHide: true, signal, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 ** 2, encoding: 'buffer'
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(signal.aborted ? 'Media analysis cancelled or timed out' : stderr.toString().slice(-1200) || error.message))
      else resolve({ stdout, stderr: stderr.toString() })
    })
  })
}

async function source(file: string, options: Cancellable<{ clip?: AgentClipSummary }>) {
  const timeout = AbortSignal.timeout(5 * 60_000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  signal.throwIfAborted()
  const filePath = await fs.realpath(file)
  const stat = await fs.stat(filePath)
  const info = await getMediaInfo(filePath, signal)
  const { clip } = options
  const start = clip?.trimStart ?? 0
  const end = Math.min(info.duration, clip?.trimEnd ?? info.duration)
  if (!Number.isFinite(end) || !Number.isFinite(start) || start < 0 || !(end > start) ||
      (clip && (!Number.isFinite(clip.startTime) || !Number.isFinite(clip.speedRate) || clip.speedRate <= 0))) {
    throw new Error('Invalid media duration or clip range')
  }
  const directory = path.join(app.getPath('userData'), 'analysis-cache')
  await fs.mkdir(directory, { recursive: true })
  const identity = [1, filePath, stat.size, stat.mtimeMs]
  function artifact(params: unknown[], ext: string) {
    const hash = createHash('sha256').update(JSON.stringify([...identity, ...params])).digest('hex')
    return path.join(directory, hash + ext)
  }
  const input = ['-ss', String(start), '-t', String(end - start), '-i', filePath]
  return { info, start, end, input, signal, artifact, result: { filePath, clipId: clip?.id } }
}

async function cachedFile<T>(file: string, signal: AbortSignal, decode: (data: Buffer) => T, generate: () => Promise<Buffer>) {
  signal.throwIfAborted()
  try {
    const value = decode(await fs.readFile(file, { signal }))
    await touchCacheFile(file)
    return { value, cached: true }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  const bytes = await generate()
  signal.throwIfAborted()
  const value = decode(bytes)
  const temp = file + '.' + randomUUID()
  try {
    await fs.writeFile(temp, bytes, { flag: 'wx', signal })
    await fs.rename(temp, file)
  } finally {
    await fs.rm(temp, { force: true })
  }
  scheduleCacheEnforcement()
  return { value, cached: false }
}

type Source = Awaited<ReturnType<typeof source>>
function measurements<T>(src: Source, params: unknown[], generate: () => Promise<T>) {
  return cachedFile<T>(src.artifact([src.start, src.end, ...params], '.json'), src.signal,
    bytes => JSON.parse(bytes.toString()), async () => Buffer.from(JSON.stringify(await generate())))
}

export async function detectSilence(filePath: string, options: Cancellable<SilenceOptions> = {}): Promise<SilenceDetectionResult> {
  const src = await source(filePath, options)
  const noiseDb = bounded(options.noiseDb, -35, -100, 0)
  const minDuration = bounded(options.minDuration, 0.5, 0.001, 86400)
  const padding = bounded(options.padding, 0, 0, 3600)
  const { value: ranges, cached } = await measurements(src, ['silence', noiseDb, minDuration], async () => {
    const { stderr } = await ffmpeg([...src.input, '-map', '0:a:0', '-af', 'silencedetect=noise=' + noiseDb + 'dB:d=' + minDuration,
      '-f', 'null', '-'], src.signal)
    const ranges: number[][] = []
    let start = src.start
    for (const line of stderr.split('\n')) {
      const match = /\bsilence_(start|end):\s*([-\d.e+]+)/i.exec(line)
      if (!match) continue
      const time = Math.min(src.end, Math.max(src.start, src.start + Number(match[2])))
      if (match[1] === 'start') start = time
      else ranges.push([start, time])
    }
    return ranges
  })
  const silences: TimelineMappedInterval[] = []
  const speechSegments: TimelineMappedInterval[] = []
  let cursor = src.start
  // Retain padding on the speech side of each internal boundary.
  for (const [start, end] of ranges) {
    const quiet = mapMediaIntervalToTimeline(start + (start > src.start ? padding : 0),
      end - (end < src.end ? padding : 0), options.clip)
    if (!quiet) continue
    const speech = mapMediaIntervalToTimeline(cursor, quiet.mediaStart, options.clip)
    if (speech) speechSegments.push(speech)
    silences.push(quiet)
    cursor = quiet.mediaEnd
  }
  const last = mapMediaIntervalToTimeline(cursor, src.end, options.clip)
  if (last) speechSegments.push(last)
  return { ...src.result, cached, noiseDb, minDuration, silences, speechSegments, mediaDuration: src.info.duration,
    totalSilenceDuration: silences.reduce((sum, s) => sum + s.duration, 0) }
}

export async function analyzeLoudness(filePath: string, options: Cancellable<LoudnessOptions> = {}): Promise<LoudnessAnalysisResult> {
  const src = await source(filePath, options)
  const targetLufs = bounded(options.targetLufs, -14, -70, 0)
  const { cached, value } = await measurements(src, ['loudness'], async () => {
    const { stderr } = await ffmpeg([...src.input, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=quiet',
      '-f', 'null', '-'], src.signal)
    const summary = stderr.slice(stderr.lastIndexOf('Summary:'))
    function metric(pattern: RegExp): string {
      const match = pattern.exec(summary)
      if (!match) throw new Error('Incomplete EBU R128 summary')
      return match[1]
    }
    return { integratedLufs: metric(/\bI:\s*(-?[\d.]+|-inf) LUFS/), loudnessRangeLu: metric(/\bLRA:\s*([\d.]+) LU/),
      truePeakDbtp: metric(/\bPeak:\s*(-?[\d.]+|-inf) dBFS/) }
  })
  const decibels = (raw: string) => raw === '-inf' ? -Infinity : Number(raw)
  const integratedLufs = decibels(value.integratedLufs)
  const gain = 100 * 10 ** ((targetLufs - integratedLufs) / 20)
  return { ...src.result, integratedLufs, truePeakDbtp: decibels(value.truePeakDbtp), loudnessRangeLu: Number(value.loudnessRangeLu),
    cached, targetLufs, recommendedVolumePercent: Math.round(Math.min(400, Math.max(10, gain))) }
}

export async function detectScenes(filePath: string, options: Cancellable<SceneOptions> = {}): Promise<SceneDetectionResult> {
  const src = await source(filePath, options)
  const threshold = bounded(options.threshold, 0.3, 0.05, 0.95)
  const minInterval = bounded(options.minInterval, 0.5, 0, 86400)
  const maxScenes = Math.round(bounded(options.maxScenes, 100, 1, 10000))
  const { value, cached } = await measurements(src, ['scenes', threshold, minInterval, maxScenes], async () => {
    const { stderr } = await ffmpeg([...src.input, '-map', '0:v:0', '-vf', 'scdet=threshold=' + threshold * 100,
      '-f', 'null', '-'], src.signal)
    const points: { mediaTime: number; score: number }[] = []
    for (const line of stderr.split('\n')) {
      const match = /lavfi\.scd\.score:\s*([\d.]+),\s*lavfi\.scd\.time:\s*([\d.e+-]+)/i.exec(line)
      if (!match) continue
      const mediaTime = src.start + Number(match[2])
      const previous = points[points.length - 1]
      if (!previous || mediaTime - previous.mediaTime >= minInterval) points.push({ mediaTime, score: Number(match[1]) / 100 })
      if (points.length >= maxScenes) break
    }
    return points
  })
  return { ...src.result, cached, threshold, scenes: value.map(p => ({ ...p, timelineTime: mapMediaTimeToTimeline(p.mediaTime, options.clip) })) }
}

function jpegDimensions(bytes: Buffer) {
  if (bytes.length < 2 || bytes.readUInt16BE(0) !== 0xffd8) throw new Error('No JPEG frame at the requested time')
  for (let i = 2; i + 9 < bytes.length && bytes[i] === 0xff;) {
    const marker = bytes[i + 1]
    const length = bytes.readUInt16BE(i + 2)
    if (marker === 0xc0 || marker === 0xc2) return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5) }
    if (length < 2 || marker === 0xda) break
    i += 2 + length
  }
  throw new Error('Invalid JPEG dimensions')
}

export async function extractFrames(filePath: string, options: Cancellable<FrameOptions> = {}): Promise<ExtractFramesResult> {
  const src = await source(filePath, options)
  if (!src.info.hasVideo) throw new Error('Media has no video stream')
  const width = Math.round(bounded(options.width, 480, 160, 960))
  const count = Math.round(bounded(options.count, 4, 1, 12))
  if (options.timestamps !== undefined && (!Array.isArray(options.timestamps) || !options.timestamps.length)) throw new Error('Expected media timestamps')
  const times = options.timestamps?.slice(0, 12) ?? Array.from({ length: count }, (_, i) => src.start + (i + 0.5) * (src.end - src.start) / count)
  const frames: ExtractFramesResult['frames'] = []
  let cached = true
  for (const mediaTime of times) {
    if (!Number.isFinite(mediaTime) || mediaTime < src.start || mediaTime > src.end) throw new Error('Timestamp outside media range')
    const seek = Math.max(0, Math.min(mediaTime, src.info.duration - 1 / (src.info.fps || 30)))
    const output = src.artifact(['frame', seek, width], '.jpg')
    const frame = await cachedFile(output, src.signal, bytes => ({ ...jpegDimensions(bytes),
      ...(options.includeBase64 && { base64: bytes.toString('base64') }) }), async () => {
      const { stdout } = await ffmpeg(['-loglevel', 'error', '-ss', String(seek), '-i', src.result.filePath, '-map', '0:v:0',
        '-frames:v', '1', '-vf', 'scale=' + width + ':-2', '-c:v', 'mjpeg', '-q:v', '3', '-f', 'image2pipe', 'pipe:1'], src.signal)
      return stdout
    })
    frames.push({ mediaTime, timelineTime: mapMediaTimeToTimeline(mediaTime, options.clip), filePath: output,
      mimeType: 'image/jpeg', ...frame.value })
    cached &&= frame.cached
  }
  return { ...src.result, cached, frames }
}
