import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { LookupFunction } from 'node:net'
import type { Dispatcher } from 'undici-types'
import { constants, openAsBlob } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { DEFAULT_AGENT_SETTINGS, type ClipTranscript, type LocalEngineKind, type TranscriptSearchMatch,
  type TranscriptSearchOptions, type TranscriptSegment, type TranscriptWord, type TranscriptionConfig,
  type TranscriptionEngineStatus, type TranscriptionOptions } from '../../shared/agent-types'
import { parseSrt } from '../../shared/subtitle-utils'
import { ffmpegPath, terminateProcess } from './ffmpeg'
import { scheduleCacheEnforcement, touchCacheFile } from './cache-manager'
import { mapMediaIntervalToTimeline } from './media-analysis'
import { loopbackTranscriptionUrl, validateTranscriptionLanguage } from './mcp-config'

const defaults = DEFAULT_AGENT_SETTINGS.transcription
const maxTime = 10 * 60_000
type Engine = TranscriptionEngineStatus['engines'][number] & { command?: string; model?: string }

async function isFile(file: string) {
  return !!file && await fs.stat(file).then(stat => stat.isFile() && stat.size > 0, () => false)
}

async function executable(configured: string, names: string[]) {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).map(s => s.replace(/^"|"$/g, '')).filter(s => path.isAbsolute(s))
  const candidates = configured ? [configured] : dirs.flatMap(dir => names.map(name => path.join(dir, name)))
  for (const candidate of candidates) {
    if (await isFile(candidate) && await fs.access(candidate, constants.X_OK).then(() => true, () => false)) return path.resolve(candidate)
  }
}

async function resolveEngines(config: TranscriptionConfig) {
  const [cpp, cli] = await Promise.all([
    executable(config.whisperCppPath, ['whisper-cli.exe', 'whisper-cli', 'main.exe']),
    executable(config.whisperCliPath, process.platform === 'win32' ? ['faster-whisper.exe', 'whisper.exe'] : ['faster-whisper', 'whisper'])
  ])
  const cppModel = /\.bin$/i.test(config.modelPath) && await isFile(config.modelPath)
  let cliModel: string | undefined
  const openaiCli = !!cli && /^whisper(?:\.exe)?$/i.test(path.basename(cli))
  if (openaiCli) {
    // Pass a checkpoint path explicitly. Whisper's default model name may trigger a download.
    const dir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'whisper')
    if (/\.pt$/i.test(config.modelPath) && await isFile(config.modelPath)) cliModel = config.modelPath
    else {
      const cached = (await fs.readdir(dir).catch(() => [] as string[])).sort().find(name => /\.pt$/i.test(name))
      if (cached && await isFile(path.join(dir, cached))) cliModel = path.join(dir, cached)
    }
  } else if (cli && config.modelPath && (await fs.stat(config.modelPath).catch(() => null))?.isDirectory()) {
    cliModel = config.modelPath
  }
  let httpUrl: string | undefined
  let httpDetail = 'Configure a loopback transcription endpoint'
  if (config.localHttpUrl) {
    try { httpUrl = loopbackTranscriptionUrl(config.localHttpUrl).href } catch (error) { httpDetail = (error as Error).message }
  }
  const engines: Engine[] = [
    { kind: 'whisper-cpp', available: !!cpp && cppModel, command: cpp, model: config.modelPath,
      detail: !cpp ? 'whisper.cpp executable not found' : !cppModel ? 'Set modelPath to an existing .bin model' : cpp },
    { kind: 'whisper-cli', available: !!cli && (!openaiCli || !!cliModel), command: cli, model: cliModel,
      detail: !cli ? 'Whisper CLI executable not found' : openaiCli && !cliModel ? 'Install a local Whisper .pt checkpoint' : cli },
    { kind: 'local-http', available: !!httpUrl, detail: httpUrl ?? httpDetail }
  ]
  const configured: Record<LocalEngineKind, string> = {
    'whisper-cpp': config.whisperCppPath || (cppModel ? config.modelPath : ''), 'whisper-cli': config.whisperCliPath, 'local-http': config.localHttpUrl
  }
  const active = config.engine === 'auto'
    ? engines.find(e => e.available && configured[e.kind]) ?? engines.find(e => e.available)
    : engines.find(e => e.kind === config.engine && e.available)
  return { engines, active }
}

export async function detectTranscriptionEngines(config = defaults): Promise<TranscriptionEngineStatus> {
  const { engines, active } = await resolveEngines(config)
  return { ready: !!active, activeEngine: active?.kind ?? null, engines: engines.map(({ kind, available, detail }) => ({ kind, available, detail })) }
}

async function run(command: string, args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1',
        ...(path.isAbsolute(ffmpegPath) && { PATH: path.dirname(ffmpegPath) + path.delimiter + (process.env.PATH ?? '') }) } })
    let first = '', last = ''
    const collect = (data: string) => {
      const head = data.slice(0, 2048 - first.length)
      first += head
      last = (last + data.slice(head.length)).slice(-6144)
    }
    child.stdout.setEncoding('utf8').on('data', collect)
    child.stderr.setEncoding('utf8').on('data', collect)
    const abort = () => terminateProcess(child)
    signal.addEventListener('abort', abort, { once: true })
    child.once('error', reject)
    child.once('close', code => {
      signal.removeEventListener('abort', abort)
      const diagnostic = first + last
      if (signal.aborted) reject(signal.reason)
      else if (code !== 0) reject(new Error(diagnostic.trim() || 'Process exited with code ' + code))
      else resolve(diagnostic)
    })
  })
}

type JsonRow = Record<string, unknown>
function row(value: unknown): JsonRow {
  return value && typeof value === 'object' ? value as JsonRow : {}
}
function interval(item: JsonRow) {
  const offsets = row(item.offsets)
  const start = typeof item.start === 'number' ? item.start : typeof offsets.from === 'number' ? offsets.from / 1000 : NaN
  const end = typeof item.end === 'number' ? item.end : typeof offsets.to === 'number' ? offsets.to / 1000 : NaN
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start ? { start, end } : null
}

const latinContinuation = new RegExp('^[\\p{Script=Latin}\\p{P}\\d]+$', 'u')
function parseWords(items: unknown, tokens = false): TranscriptWord[] {
  const words: TranscriptWord[] = []
  for (const item of Array.isArray(items) ? items.map(row) : []) {
    const time = interval(item)
    const raw = item.word ?? item.text
    if (!time || typeof raw !== 'string' || !raw.trim() || (tokens && /^\[_.*\]$/.test(raw.trim()))) continue
    const previous = words[words.length - 1]
    if (tokens && previous && !/^\s/.test(raw) && latinContinuation.test(raw)) {
      previous.text += raw
      previous.end = Math.max(previous.end, time.end)
      continue
    }
    const p = item.probability ?? item.p ?? item.confidence
    words.push({ ...time, text: raw.trim(), ...(typeof p === 'number' && p >= 0 && p <= 1 && { confidence: p }) })
  }
  return words
}

function parseJson(raw: unknown) {
  const data = row(raw)
  const rows = data.transcription ?? data.segments
  if (!Array.isArray(rows)) throw new Error('ASR response is missing timestamped segments')
  const globalWords = parseWords(data.words)
  let cursor = 0
  const segments: TranscriptSegment[] = []
  for (const item of rows.map(row)) {
    if (typeof item.text !== 'string') throw new Error('Invalid ASR segment text')
    if (!item.text.trim()) continue
    const time = interval(item)
    if (!time) throw new Error('Invalid ASR segment timestamps')
    let words = parseWords(item.words ?? item.tokens, !item.words && !!item.tokens)
    if (!words.length && globalWords.length) {
      while (cursor < globalWords.length && globalWords[cursor].end <= time.start) cursor++
      for (let i = cursor; i < globalWords.length && globalWords[i].start < time.end; i++) words.push(globalWords[i])
    }
    words = words.map(w => ({ ...w, start: Math.max(time.start, w.start), end: Math.min(time.end, w.end) })).filter(w => w.end > w.start)
    segments.push({ ...time, id: String(item.id ?? segments.length), text: item.text.trim(), ...(words.length && { words }),
      ...(typeof item.speaker === 'string' && { speaker: item.speaker }) })
  }
  const language = row(data.result).language ?? data.language
  return { segments, language: typeof language === 'string' ? language : undefined }
}

async function runCli(engine: Engine, wav: string, language: string, signal: AbortSignal) {
  const dir = path.dirname(wav)
  const cpp = engine.kind === 'whisper-cpp'
  const prefix = path.join(dir, cpp ? 'transcript' : path.basename(wav, '.wav'))
  const args = cpp ? ['-m', engine.model!, '-f', wav, '-of', prefix, '-l', language]
    : [wav, '--output_format', 'json', '--output_dir', dir, ...(engine.model ? ['--model', engine.model] : []),
      ...(language === 'auto' ? [] : ['--language', language])]
  const variants = cpp ? [['-ojf'], ['-oj'], ['-osrt']] : [['--word_timestamps', 'True'], []]
  for (let index = 0; index < variants.length; index++) {
    const flags = variants[index]
    const srt = flags[0] === '-osrt'
    const output = prefix + (srt ? '.srt' : '.json')
    let diagnostic = ''
    try {
      diagnostic = await run(engine.command!, [...args, ...flags], signal)
      const content = await fs.readFile(output, { encoding: 'utf8', signal })
      if (!srt) return parseJson(JSON.parse(content))
      const segments = parseSrt(content).map(({ startTime: start, endTime: end, text }, i) => ({ id: String(i), start, end, text }))
      if (!segments.length && content.trim()) throw new Error('Invalid ASR subtitle output')
      return { segments, language: undefined }
    } catch (error) {
      signal.throwIfAborted()
      const message = diagnostic + ' ' + (error as Error).message
      if (index === variants.length - 1 || !message.includes(flags[0]) ||
          !/unknown|unrecognized|unsupported|not supported|invalid (?:argument|option|flag)|unexpected argument/i.test(message)) throw error
      await fs.rm(output, { force: true })
    }
  }
  throw new Error('No supported ASR output format')
}

async function runHttp(endpoint: string, wav: string, language: string, signal: AbortSignal) {
  const url = loopbackTranscriptionUrl(endpoint)
  let pinnedLookup: LookupFunction | undefined
  if (url.hostname === 'localhost') {
    const addresses = await lookup('localhost', { all: true })
    if (!addresses.length || addresses.some(a => a.address !== '::1' && a.address !== '127.0.0.1')) {
      throw new Error('localhost must resolve exclusively to loopback')
    }
    pinnedLookup = (_hostname, options, callback) => {
      if (options.all) callback(null, addresses)
      else callback(null, addresses[0].address, addresses[0].family)
    }
  }
  const body = new FormData()
  body.set('file', await openAsBlob(wav, { type: 'audio/wav' }), 'audio.wav')
  body.set('model', 'whisper-1')
  body.set('response_format', 'verbose_json')
  if (language !== 'auto') body.set('language', language)
  // Use a direct socket for this fetch, independent of system proxy settings. Keeping
  // the URL hostname preserves Host, TLS SNI and certificate checks for localhost.
  const dispatcher = {
    dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) {
      const client = url.protocol === 'https:' ? https : http
      const socketOptions = { method: 'POST', headers: options.headers as http.OutgoingHttpHeaders,
        agent: false as const, lookup: pinnedLookup, autoSelectFamily: true, signal }
      const req = client.request(url, socketOptions, res => {
        res.once('error', error => handler.onError!(error))
        handler.onHeaders!(res.statusCode!, res.rawHeaders.map(h => Buffer.from(h, 'latin1')), () => res.resume(), res.statusMessage || '')
        res.on('data', chunk => { if (!handler.onData!(chunk)) res.pause() })
        res.once('end', () => handler.onComplete!([]))
      })
      req.once('error', error => handler.onError!(error))
      handler.onConnect!(error => req.destroy(error))
      void pipeline(Readable.from(options.body as AsyncIterable<Uint8Array>), req).catch(error => req.destroy(error))
      return true
    }
  }
  const request = { method: 'POST', body, signal, redirect: 'error' as const, dispatcher }
  const response = await fetch(url, request)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Local transcription service returned HTTP ' + response.status)
  }
  return parseJson(await response.json())
}

const hash = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
async function source(file: string) {
  const filePath = await fs.realpath(file)
  const stat = await fs.stat(filePath)
  if (!stat.isFile()) throw new Error('Expected a media file')
  return { filePath, dir: path.join(app.getPath('userData'), 'analysis-cache'),
    prefix: 'transcript-' + hash([1, filePath, stat.size, stat.mtimeMs]) + '-' }
}
async function readCached(file: string): Promise<ClipTranscript | null> {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8')) as ClipTranscript
    if (!Array.isArray(data?.segments) || !Number.isFinite(Date.parse(data.generatedAt)) ||
        typeof data.fullText !== 'string' || typeof data.language !== 'string' || typeof data.engine !== 'string' ||
        !data.segments.every(s => interval(row(s)) && typeof s.text === 'string' && (s.words === undefined ||
          Array.isArray(s.words) && s.words.every(w => interval(row(w)) && typeof w.text === 'string')))) return null
    return { ...data, cached: true }
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) return null
    throw error
  }
}

export async function getCachedTranscript(filePath: string, config?: Partial<TranscriptionConfig>): Promise<ClipTranscript | null> {
  const src = await source(filePath)
  let latest: ClipTranscript | null = null
  let latestFile = ''
  const names = await fs.readdir(src.dir).catch(error => { if (!missing(error)) throw error; return [] })
  for (const name of names) {
    if (!name.startsWith(src.prefix) || !name.endsWith('.json')) continue
    const file = path.join(src.dir, name)
    const entry = await readCached(file)
    if (!entry || (config?.engine && config.engine !== 'auto' && entry.engine !== config.engine)) continue
    if (config?.language && name !== src.prefix + hash([entry.engine, validateTranscriptionLanguage(config.language)]) + '.json') continue
    if (!latest || entry.generatedAt > latest.generatedAt) { latest = entry; latestFile = file }
  }
  if (latest) await touchCacheFile(latestFile)
  return latest
}

export async function transcribeMedia(file: string, options: TranscriptionOptions & {
  config?: TranscriptionConfig; signal?: AbortSignal; timeoutMs?: number
} = {}): Promise<ClipTranscript> {
  const config = options.config ?? defaults
  const language = validateTranscriptionLanguage(options.language ?? config.language)
  const timeout = AbortSignal.timeout(Math.max(1, Math.min(maxTime, options.timeoutMs ?? maxTime)))
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  signal.throwIfAborted()
  const { active, engines } = await resolveEngines(config)
  if (!active) throw new Error(engines.find(e => e.kind === config.engine)?.detail ?? 'Configure a local ASR engine first')
  const src = await source(file)
  const cache = path.join(src.dir, src.prefix + hash([active.kind, language]) + '.json')
  const hit = await readCached(cache)
  signal.throwIfAborted()
  if (hit) {
    await touchCacheFile(cache)
    return { ...hit, clipId: options.clip?.id }
  }
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'zclip-asr-'))
  try {
    const wav = path.join(temp, 'audio.wav')
    await run(ffmpegPath, ['-hide_banner', '-y', '-i', src.filePath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav], signal)
    const parsed = active.kind === 'local-http' ? await runHttp(active.detail, wav, language, signal)
      : await runCli(active, wav, language, signal)
    const result: ClipTranscript = { filePath: src.filePath, engine: active.kind, language: parsed.language || language,
      cached: false, generatedAt: new Date().toISOString(), segments: parsed.segments, fullText: parsed.segments.map(s => s.text).join(' ') }
    await fs.mkdir(src.dir, { recursive: true })
    const staged = cache + '.' + randomUUID() + '.tmp'
    try {
      await fs.writeFile(staged, JSON.stringify(result), { flag: 'wx', mode: 0o600, signal })
      signal.throwIfAborted()
      await fs.rename(staged, cache)
    } finally {
      await fs.rm(staged, { force: true })
    }
    scheduleCacheEnforcement()
    return { ...result, clipId: options.clip?.id }
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function searchTranscriptsAndSubtitles(options: TranscriptSearchOptions): Promise<TranscriptSearchMatch[]> {
  const { query, caseSensitive, clipId } = options
  if (typeof query !== 'string' || !query.trim()) throw new Error('Enter a search query')
  let expression: RegExp | undefined
  if (options.regex) {
    if (query.length > 256) throw new Error('Search regex exceeds 256 characters')
    try { expression = new RegExp(query, caseSensitive ? 'u' : 'iu') } catch { throw new Error('Invalid search regex') }
  }
  const needle = caseSensitive ? query : query.toLowerCase()
  const matches: TranscriptSearchMatch[] = []
  function matching(texts: string[]): boolean[] {
    if (!expression) return texts.map(text => (caseSensitive ? text : text.toLowerCase()).includes(needle))
    // Bound backtracking in V8 even for a short, valid pattern.
    return runInNewContext('texts.map(text => expression.test(text))', { texts, expression }, { timeout: 100 }) as boolean[]
  }
  const byFile = new Map<string, ClipTranscript | null>()
  for (const clip of options.includeTranscripts === false ? [] : options.clips) {
    if (clipId && clip.id !== clipId) continue
    if (!byFile.has(clip.filePath)) byFile.set(clip.filePath, await getCachedTranscript(clip.filePath))
    const segments = byFile.get(clip.filePath)?.segments ?? []
    const texts = segments.flatMap(s => [s.text, ...(s.words ?? []).map(w => w.text)])
    const found = matching(texts)
    let index = 0
    for (const segment of segments) {
      const segmentMatches = found[index++]
      const words = segment.words?.filter(() => found[index++])
      const hits = words?.length ? words : segmentMatches ? [segment] : []
      for (const hit of hits) {
        const interval = mapMediaIntervalToTimeline(hit.start, hit.end, clip)
        if (interval) matches.push({ source: 'transcript', clipId: clip.id, filePath: clip.filePath, text: hit.text, ...interval })
      }
    }
  }
  if (options.includeSubtitles !== false) {
    const cues = options.subtitles.filter(cue => !clipId || cue.clipId === clipId)
    const found = matching(cues.map(cue => cue.text))
    const clips = new Map(options.clips.map(clip => [clip.id, clip]))
    cues.forEach((cue, i) => {
      if (!found[i]) return
      const clip = cue.clipId ? clips.get(cue.clipId) : undefined
      const interval = clip && mapMediaIntervalToTimeline(clip.trimStart + (cue.startTime - clip.startTime) * clip.speedRate,
        clip.trimStart + (cue.endTime - clip.startTime) * clip.speedRate, clip)
      matches.push({ source: 'subtitle', subtitleId: cue.id, clipId: cue.clipId, text: cue.text,
        ...(interval && { mediaStart: interval.mediaStart, mediaEnd: interval.mediaEnd, filePath: clip?.filePath }),
        timelineStart: cue.startTime, timelineEnd: cue.endTime })
    })
  }
  return matches.sort((a, b) => a.timelineStart! - b.timelineStart! || a.timelineEnd! - b.timelineEnd!)
}
