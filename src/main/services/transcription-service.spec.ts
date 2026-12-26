// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { SpawnOptions } from 'node:child_process'
import { DEFAULT_AGENT_SETTINGS, type TranscriptionConfig } from '../../shared/agent-types'
import { fixtureClip, makeMediaFixture } from '../test/media-fixture'
import { detectTranscriptionEngines, getCachedTranscript, searchTranscriptsAndSubtitles, transcribeMedia } from './transcription-service'

let dir: string, media: string, cpp: string, cli: string, model: string
vi.mock('electron', () => ({ app: { getPath: () => dir } }))
// Windows cannot spawn a shebang script without a shell. Use Node as its interpreter on all platforms.
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn(cmd: string, args: string[], options: SpawnOptions) {
    if (cmd.endsWith('.cjs')) {
      expect(options).toMatchObject({ windowsHide: true, shell: false })
      return actual.spawn(process.execPath, [cmd, ...args], options)
    }
    return actual.spawn(cmd, args, options)
  } }
})

const defaults = DEFAULT_AGENT_SETTINGS.transcription
function config(engine: TranscriptionConfig['engine']): TranscriptionConfig {
  return { ...defaults, engine, whisperCppPath: cpp, whisperCliPath: cli, modelPath: model }
}
async function calls(script: string): Promise<string[][]> {
  return (await fs.readFile(script + '.log', 'utf8')).trim().split('\n').map(line => JSON.parse(line))
}
async function cleaned(wav: string) {
  await expect(fs.stat(wav)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.stat(path.dirname(wav))).rejects.toMatchObject({ code: 'ENOENT' })
}
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zclip-transcription-test-'))
  media = makeMediaFixture(dir)
  model = path.join(dir, 'fixture.bin')
  await fs.writeFile(model, 'fixture')
  cpp = path.join(dir, 'cpp.cjs')
  cli = path.join(dir, 'cli.cjs')
  const common = [
    "const fs = require('node:fs'), path = require('node:path'), args = process.argv.slice(2)",
    "fs.appendFileSync(__filename + '.log', JSON.stringify(args) + '\\n')",
    "const value = flag => args[args.indexOf(flag) + 1]",
    "const wav = args.includes('-f') ? value('-f') : args[0]",
    "const data = fs.readFileSync(wav), fmt = data.indexOf('fmt ') + 8",
    "if (data.toString('ascii', 0, 4) !== 'RIFF' || data.readUInt16LE(fmt) !== 1 || data.readUInt16LE(fmt+2) !== 1 || data.readUInt32LE(fmt+4) !== 16000 || data.readUInt16LE(fmt+14) !== 16) throw Error('Unexpected WAV format')"
  ].join('\n')
  await fs.writeFile(cpp, common + '\n' + [
    "const lang = value('-l'), prefix = value('-of')",
    "if (lang === 'fr') throw Error('fixture failure')",
    "if (lang === 'it') { setInterval(() => {}, 1000); return }",
    "if (lang === 'ja' && !args.includes('-osrt')) { console.error('unknown argument: ' + args.at(-1)); process.exit(1) }",
    "if (args.includes('-osrt')) fs.writeFileSync(prefix + '.srt', '1\\n00:00:00,000 --> 00:00:01,000\\nFallback\\n')",
    "else fs.writeFileSync(prefix + '.json', JSON.stringify({ result: {language:'en'}, transcription:[{text:' A greeting', offsets:{from:0,to:2000}, tokens:[{text:' A',offsets:{from:100,to:400},p:0.9},{text:' greet',offsets:{from:500,to:900}},{text:'ing',offsets:{from:900,to:1400}}]}]}))"
  ].join('\n'), { mode: 0o700 })
  await fs.writeFile(cli, common + '\n' + [
    "if (args.includes('de') && args.includes('--word_timestamps')) { console.error('unrecognized arguments: --word_timestamps True'); process.exit(2) }",
    "fs.writeFileSync(path.join(value('--output_dir'), path.basename(wav, '.wav') + '.json'), JSON.stringify({language:'en',segments:[{start:1,end:2,text:'Hello',words:[{start:1,end:1.9,word:' Hello',probability:0.8}]}]}))"
  ].join('\n'), { mode: 0o700 })
})
afterAll(async () => { await fs.rm(dir, { force: true, recursive: true }) })

it('detects local engines, parses full cpp JSON and reuses the media cache across timeline edits', async () => {
  expect(await detectTranscriptionEngines(config('auto'))).toMatchObject({ ready: true, activeEngine: 'whisper-cpp' })
  expect(await detectTranscriptionEngines({ ...config('whisper-cpp'), modelPath: cli })).toMatchObject({ ready: false })
  const options = { config: config('whisper-cpp'), clip: fixtureClip(media) }
  const first = await transcribeMedia(media, options)
  expect(first).toMatchObject({ cached: false, language: 'en', fullText: 'A greeting', segments: [
    { start: 0, end: 2, words: [{ text: 'A', start: 0.1, end: 0.4, confidence: 0.9 }, { text: 'greeting', start: 0.5, end: 1.4 }] }] })
  const second = await transcribeMedia(media, { ...options, clip: { ...options.clip, id: 'copy', startTime: 20 } })
  expect(second).toMatchObject({ cached: true, clipId: 'copy', generatedAt: first.generatedAt })
  const [args] = await calls(cpp)
  expect(await calls(cpp)).toHaveLength(1)
  expect(args).toEqual(['-m', model, '-f', expect.any(String), '-of', expect.any(String), '-l', 'auto', '-ojf'])
  await cleaned(args[args.indexOf('-f') + 1])
})

it('searches both sources in timeline order using the clipped, speed-adjusted interval for each word or phrase', async () => {
  await transcribeMedia(media, { config: config('whisper-cpp') })
  const clip = fixtureClip(media)
  const options = { clips: [clip, { ...clip, id: 'copy', startTime: 20 }], query: 'GREET',
    subtitles: [{ id: 'cue', clipId: clip.id, startTime: 10.25, endTime: 10.75, text: 'greeting again' }] }
  expect(await searchTranscriptsAndSubtitles(options)).toMatchObject([
    { source: 'transcript', clipId: clip.id, text: 'greeting', mediaStart: 0.5, mediaEnd: 1.4, timelineStart: 10, timelineEnd: 10.45 },
    { source: 'subtitle', subtitleId: 'cue', mediaStart: 1, mediaEnd: 2, timelineStart: 10.25, timelineEnd: 10.75 },
    { source: 'transcript', clipId: 'copy', timelineStart: 20 }
  ])
  expect(await searchTranscriptsAndSubtitles({ ...options, query: 'A greeting', clipId: 'copy' })).toMatchObject([
    { source: 'transcript', mediaStart: 0.5, mediaEnd: 2, timelineStart: 20, timelineEnd: 20.75 }])
  expect(await searchTranscriptsAndSubtitles({ ...options, caseSensitive: true })).toEqual([])
  expect(await searchTranscriptsAndSubtitles({ ...options, query: '^greet', regex: true, includeTranscripts: false })).toHaveLength(1)
  await expect(searchTranscriptsAndSubtitles({ ...options, query: '[', regex: true })).rejects.toThrow(/regex/)
  await expect(searchTranscriptsAndSubtitles({ ...options, query: 'x'.repeat(257), regex: true })).rejects.toThrow(/256/)
})

it('reads CLI JSON and falls back only for unsupported output or word options', async () => {
  for (const language of ['en', 'de']) {
    const transcript = await transcribeMedia(media, { config: config('whisper-cli'), language })
    expect(transcript.segments).toMatchObject([{ text: 'Hello', words: [{ text: 'Hello', start: 1, end: 1.9, confidence: 0.8 }] }])
  }
  const logs = await calls(cli)
  expect(logs.map(args => args.includes('--word_timestamps'))).toEqual([true, true, false])
  expect(logs[0]).toEqual([expect.any(String), '--output_format', 'json', '--output_dir', expect.any(String), '--language', 'en', '--word_timestamps', 'True'])
  await cleaned(logs[0][0])
  const fallback = await transcribeMedia(media, { config: config('whisper-cpp'), language: 'ja' })
  expect(fallback.segments).toMatchObject([{ text: 'Fallback', start: 0, end: 1 }])
  expect((await calls(cpp)).filter(a => a.includes('ja')).map(a => a[a.length - 1])).toEqual(['-ojf', '-oj', '-osrt'])
  expect(await getCachedTranscript(media)).toMatchObject({ cached: true, fullText: 'Fallback' })
})

it('cleans up after failure, cancellation and timeout and ignores obsolete fingerprints', async () => {
  const cfg = config('whisper-cpp')
  await expect(transcribeMedia(media, { config: cfg, language: 'fr' })).rejects.toThrow('fixture failure')
  const args = (await calls(cpp)).filter(a => a.includes('fr'))
  expect(args).toHaveLength(1)
  await cleaned(args[0][args[0].indexOf('-f') + 1])
  await expect(transcribeMedia(media, { config: cfg, language: 'x --help' })).rejects.toThrow(/language/)
  await expect(transcribeMedia(media, { config: cfg, signal: AbortSignal.abort() })).rejects.toThrow()
  await expect(transcribeMedia(media, { config: cfg, language: 'it', timeoutMs: 1500 })).rejects.toThrow()
  const hung = (await calls(cpp)).find(a => a.includes('it'))!
  await cleaned(hung[hung.indexOf('-f') + 1])
  const copy = path.join(dir, 'changed.mkv')
  await fs.copyFile(media, copy)
  await transcribeMedia(copy, { config: cfg })
  const future = new Date(Date.now() + 5000)
  await fs.utimes(copy, future, future)
  expect(await getCachedTranscript(copy)).toBeNull()
})

it('sends multipart PCM only to loopback, parses verbose words and refuses remote hosts and redirects', async () => {
  const requests: { url?: string; type?: string; body: Buffer }[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ url: req.url, type: req.headers['content-type'], body: Buffer.concat(chunks) })
    if (req.url === '/redirect') { res.writeHead(307, { Location: '/must-not-follow' }); res.end(); return }
    res.end(JSON.stringify({ language: 'en', segments: [{ text: 'Hello', start: 0, end: 1 }], words: [{ word: 'Hello', start: 0.1, end: 0.9 }] }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://localhost:' + (server.address() as AddressInfo).port
  const cfg = { ...config('local-http'), localHttpUrl: url + '/transcribe' }
  try {
    expect(await transcribeMedia(media, { config: cfg, language: 'en' })).toMatchObject({ engine: 'local-http',
      segments: [{ words: [{ text: 'Hello', start: 0.1, end: 0.9 }] }] })
    expect(requests[0].type).toMatch(/^multipart\/form-data; boundary=/)
    const body = requests[0].body.toString('latin1')
    for (const value of ['name="file"', 'audio/wav', 'RIFF', 'name="model"', 'whisper-1', 'verbose_json', 'name="language"']) expect(body).toContain(value)
    await expect(transcribeMedia(media, { config: { ...cfg, localHttpUrl: url + '/redirect' } })).rejects.toThrow()
    await expect(transcribeMedia(media, { config: { ...cfg, localHttpUrl: 'https://remote.example/v1/audio/transcriptions' } })).rejects.toThrow(/loopback/)
    expect(requests.map(r => r.url)).toEqual(['/transcribe', '/redirect'])
  } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
})
