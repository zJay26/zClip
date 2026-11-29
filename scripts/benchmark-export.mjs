// Run from the repository root. All FFmpeg commands use the production compiler.
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { performance } from 'node:perf_hooks'
import { parseArgs } from 'node:util'
import { createServer } from 'vite'

const { values } = parseArgs({ options: {
  runs: { type: 'string', default: '3' }, warmups: { type: 'string', default: '1' },
  seconds: { type: 'string', default: '20' }, size: { type: 'string', default: '1920x1080' },
  encoder: { type: 'string', default: 'auto' }, out: { type: 'string', default: os.tmpdir() }
} })
function integer(value, min, max, label) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid ${label}: ${value}`)
  return n
}
const runs = integer(values.runs, 1, 50, 'runs')
const warmups = integer(values.warmups, 0, 10, 'warmups')
const seconds = integer(values.seconds, 2, 600, 'seconds')
if (!/^\d+x\d+$/.test(values.size)) throw new Error('Use --size=WIDTHxHEIGHT')
const [width, height] = values.size.split('x').map((part) => integer(part, 64, 4096, 'dimension'))
if (width % 2 || height % 2) throw new Error('Use even dimensions')
if (!['auto', 'nvenc', 'qsv', 'amf'].includes(values.encoder)) throw new Error('Unknown encoder')
const fps = 30
await mkdir(values.out, { recursive: true })
const directory = await mkdtemp(path.join(path.resolve(values.out), 'zclip-benchmark-'))
const server = await createServer({ configFile: false, appType: 'custom', logLevel: 'error',
  server: { middlewareMode: true, hmr: false, watch: null, ws: false }, optimizeDeps: { noDiscovery: true } })
const load = (module) => server.ssrLoadModule('/src/main/services/' + module + '.ts')
function gpuInventory() {
  const windows = process.platform === 'win32'
  const proc = windows
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion | ConvertTo-Json -Compress'],
      { encoding: 'utf8', windowsHide: true, timeout: 15_000 })
    : spawnSync('nvidia-smi', ['--query-gpu=uuid,name,driver_version', '--format=csv,noheader'],
      { encoding: 'utf8', timeout: 10_000 })
  if (proc.status !== 0 || !proc.stdout?.trim()) return null
  if (!windows) return proc.stdout.trim().split(/\r?\n/)
  try { return JSON.parse(proc.stdout.trim()) } catch { return null }
}

const number = (value) => Number.isFinite(value) ? Number(value.toFixed(3)) : null

// WDDM counters identify the FFmpeg process and each individual adapter/engine.
// nvidia-smi exposes whole-device counters, which can include other processes.
function monitorGpu(pid) {
  const windows = process.platform === 'win32'
  const command = windows ? 'powershell.exe' : 'nvidia-smi'
  const script = `
    $ErrorActionPreference = 'Stop'
    while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) {
      Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE 'pid_${pid}_%'" |
        Where-Object { $_.Name -like 'pid_${pid}_*' } |
        ForEach-Object { [Console]::WriteLine(('{0},{1}' -f $_.Name, $_.UtilizationPercentage)) }
      Start-Sleep -Milliseconds 500
    }`
  const args = windows ? ['-NoProfile', '-NonInteractive', '-Command', script] :
    ['--query-gpu=uuid,utilization.gpu,utilization.encoder,utilization.decoder', '--format=csv,noheader,nounits', '-lms', '500']
  const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
  const samples = new Map()
  let active = true
  child.on('error', () => {}) // Missing counters are reported as null.
  function sample(key, raw) {
    if (!active || !raw || !/^\d+(\.\d+)?$/.test(raw)) return
    const value = Number(raw)
    const data = samples.get(key) ?? { count: 0, sum: 0, peakPercent: 0 }
    data.count++
    data.sum += value
    data.peakPercent = Math.max(data.peakPercent, value)
    samples.set(key, data)
  }
  createInterface({ input: child.stdout }).on('line', (line) => {
    const [device, a, b, c] = line.split(',').map((item) => item.trim())
    if (windows) sample(device.replace(/^pid_\d+_/, ''), a)
    else if (device.startsWith('GPU-')) {
      sample(device + '/gpu', a)
      sample(device + '/videoEncode', b)
      sample(device + '/videoDecode', c)
    }
  })
  return () => {
    active = false
    child.kill()
    return { scope: windows ? 'Windows per-process GPU engines' : 'NVIDIA whole device',
      counters: samples.size ? Object.fromEntries(Array.from(samples, ([key, data]) =>
        [key, { samples: data.count, meanPercent: number(data.sum / data.count), peakPercent: data.peakPercent }])) : null }
  }
}

try {
  const { ffmpegPath, ffprobePath } = await load('ffmpeg')
  const { getMediaInfo } = await load('media-engine')
  const { buildTimelineFFmpegArgs, describeExportPipeline } = await load('export-service')
  const { buildSubtitleScript } = await load('subtitle-script')
  const { resolveExportEncodingOptions } = await load('export-quality')
  const { detectPreferredH264Encoder, probeH264Encoder } = await load('hardware-encoder')
  const checked = (exe, args) => {
    const proc = spawnSync(exe, args, { cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 900_000 })
    if (proc.error || proc.status !== 0) throw new Error(String(proc.error || proc.stderr).slice(-1600))
    return proc.stdout.trim()
  }
  const git = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true })
  const hardware = values.encoder === 'auto' ? await detectPreferredH264Encoder() :
    await probeH264Encoder(values.encoder) ? values.encoder : 'software'
  const report = { baseCommit: git.stdout?.trim(), ffmpeg: checked(ffmpegPath, ['-version']).split('\n')[0],
    ffmpegPath, ffprobePath, gpuInventory: gpuInventory(), platform: os.platform(), osRelease: os.release(), cpu: os.cpus()[0]?.model,
    logicalCpus: os.availableParallelism(), width, height, fps, seconds, runs, warmups, requestedEncoder: values.encoder,
    probedEncoder: hardware, modes: [], measurements: [], summary: [] }
  console.log(directory)
  const input = path.join(directory, 'source.mp4')
  checked(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
    `testsrc2=s=${width}x${height}:r=${fps}:d=${seconds}`, '-f', 'lavfi', '-i',
    `sine=frequency=660:sample_rate=48000:duration=${seconds}`, '-c:v', 'libx264',
    '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', input])
  const mediaInfo = await getMediaInfo(input)
  const clip = (id, startTime, trimBoundStart, trimBoundEnd, trackIndex = 0) => ({
    id, groupId: id, filePath: input, mediaInfo, duration: seconds, startTime, trimBoundStart, trimBoundEnd,
    track: 'video', trackIndex, embeddedAudioEnabled: trackIndex === 0
  })
  const half = seconds / 2
  const scenes = [
    { name: 'simple', clips: [clip('clip', 0, 0, seconds)], ops: {}, transitions: [], cues: [] },
    { name: 'layered', clips: [clip('left', 0, half, seconds), clip('right', half, 0, half),
      clip('upper', seconds / 4, 0, half, 1)], ops: { upper: [
        { id: 'pip', type: 'transform', enabled: true, params: { fit: 'contain', scale: 0.4, x: width / 4,
          y: 0, rotation: 0, opacity: 85, flipX: false, flipY: false } }
      ] }, transitions: [{ id: 'cut', type: 'crossfade', leftClipId: 'left', rightClipId: 'right',
        startOffset: -0.25, endOffset: 0.25 }],
      cues: [{ id: 'caption', startTime: seconds / 4, endTime: 3 * seconds / 4, text: 'zClip 字幕 / Caption' }] }
  ]
  const size = { w: width, h: height }
  await writeFile(path.join(directory, 'captions.ass'), buildSubtitleScript(scenes[1].cues, size))
  const modes = []
  for (const scene of scenes) {
    const policies = [['cpu', 'software', 'software'], ['encode-only', hardware, 'software'],
      scene.name === 'simple' ? ['direct', hardware, 'auto'] : ['decode-with-filters', hardware, 'prefer-hardware-decode']]
    for (const [name, encoder, decode] of policies) {
      const id = scene.name + '/' + name
      if (name !== 'cpu' && hardware === 'software') {
        report.modes.push({ id, status: 'skipped', reason: 'No usable hardware encoder' })
        continue
      }
      const output = path.join(directory, `${scene.name}-${name}.mp4`)
      const encoding = resolveExportEncodingOptions({ format: 'mp4', quality: 'custom', resolution: 'original',
        outputPath: output, customOptions: { videoBitrateKbps: 6000, audioBitrateKbps: 128, h264Preset: 'medium' } })
      const args = buildTimelineFFmpegArgs(scene.clips, scene.ops, output, size, seconds, scene.transitions, [],
        encoding, 'mp4', undefined, undefined, undefined, encoder, scene.cues.length > 0, decode)
      const pipeline = describeExportPipeline(args, 'video', 'mp4')
      if ((name === 'direct' || name === 'decode-with-filters') && pipeline.decoder === 'software') {
        report.modes.push({ id, status: 'skipped', reason: 'Input ineligible for hardware decode', pipeline })
        continue
      }
      report.modes.push({ id, status: 'scheduled', pipeline, args })
      modes.push({ id, args, output })
    }
  }
  async function measure(mode, collect) {
    const start = performance.now()
    const child = spawn(ffmpegPath, ['-hide_banner', '-nostats', '-benchmark', ...mode.args],
      { cwd: directory, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
        timeout: Math.max(120_000, seconds * 15_000), killSignal: 'SIGKILL' })
    const stop = collect && child.pid ? monitorGpu(child.pid) : () => null
    let log = ''
    child.stderr.on('data', (chunk) => { log = (log + chunk).slice(-32768) })
    let code, wall, gpu
    try {
      code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
    } finally {
      wall = (performance.now() - start) / 1000
      gpu = stop()
    }
    if (code !== 0) throw new Error(log.slice(-1600))
    const meta = JSON.parse(checked(ffprobePath, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', mode.output]))
    const video = meta.streams.find((s) => s.codec_type === 'video')
    const [num, den] = (video?.avg_frame_rate || '0/1').split('/').map(Number)
    if (video?.codec_name !== 'h264' || video.width !== width || video.height !== height ||
        Math.abs(num / den - fps) > 0.01 || Number(video.nb_frames) !== seconds * fps ||
        !meta.streams.some((s) => s.codec_name === 'aac') || Math.abs(Number(meta.format.duration) - seconds) > 0.12) {
      throw new Error('Output failed frame count, duration, geometry or stream verification')
    }
    const match = /bench:\s+utime=([\d.]+)s\s+stime=([\d.]+)s/.exec(log)
    const measuredCpu = match ? Number(match[1]) + Number(match[2]) : NaN
    const cpu = measuredCpu > 0 ? measuredCpu : NaN
    return { wallSeconds: number(wall), cpuSeconds: number(cpu), cpuPercentOneCore: number(100 * cpu / wall),
      cpuPercentMachine: number(100 * cpu / wall / report.logicalCpus), realtime: number(seconds / wall), gpu,
      frames: Number(video.nb_frames), outputBytes: (await stat(mode.output)).size }
  }
  const failures = new Set()
  for (let round = -warmups; round < runs; round++) {
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[(i + round + warmups) % modes.length]
      if (failures.has(mode.id)) continue
      try {
        const result = await measure(mode, round >= 0)
        if (round >= 0) report.measurements.push({ mode: mode.id, run: round + 1, ...result })
      } catch (error) {
        failures.add(mode.id)
        Object.assign(report.modes.find((item) => item.id === mode.id),
          { status: 'failed', error: String(error), round: round < 0 ? 'warmup' : round + 1 })
      }
    }
  }
  const median = (values) => {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
    return sorted.length ? number((sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2) : null
  }
  const enginePeak = (row, name) => {
    const counters = Object.entries(row.gpu?.counters ?? {}).filter(([key]) => key.toLowerCase().endsWith(name))
    return counters.length ? Math.max(...counters.map(([, counter]) => counter.peakPercent)) : null
  }
  for (const mode of report.modes.filter((item) => item.status === 'scheduled')) {
    mode.status = 'verified'
    const rows = report.measurements.filter((row) => row.mode === mode.id)
    report.summary.push({ mode: mode.id, runs: rows.length, medianWallSeconds: median(rows.map((r) => r.wallSeconds)),
      medianCpuSeconds: median(rows.map((r) => r.cpuSeconds)), medianCpuPercentMachine: median(rows.map((r) => r.cpuPercentMachine)),
      medianPeakVideoEncodePercent: median(rows.map((r) => enginePeak(r, 'videoencode'))),
      medianPeakVideoDecodePercent: median(rows.map((r) => enginePeak(r, 'videodecode'))) })
  }
  await writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.table(report.modes.map(({ id, status, reason }) => ({ mode: id, status, reason: reason || '' })))
  console.table(report.summary)
  if (failures.size) process.exitCode = 1
} finally {
  await server.close()
}
