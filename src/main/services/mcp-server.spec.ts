// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import type { BrowserWindow } from 'electron'
import { DEFAULT_AGENT_SETTINGS, type AgentActivityEvent, type AgentCommandResult, type EditorCommand } from '../../shared/agent-types'
import { authorizeMediaPath, clearAuthorizedMediaPaths, isMediaPathAuthorized } from '../security/media-access'
import { makeMediaFixture, fixtureClip } from '../test/media-fixture'
import { clearAssistantApiKey, connectionFilePath, getAssistantApiKey, getMcpClientConfigSnippets, getMcpToken, hasAssistantApiKey,
  isPathWithinAllowedDirectories, loadAgentSettings, rotateMcpToken, saveAgentSettings, setAssistantApiKey, validateAgentSettings } from './mcp-config'
import { getMediaInfo } from './media-engine'
import { McpServer } from './mcp-server'
import { textResult } from './mcp-registry'

let directory: string, allowed: string, sibling: string, source: string
let server: McpServer, token: string, url: string
let settings = structuredClone(DEFAULT_AGENT_SETTINGS)
let events: AgentActivityEvent[], calls: EditorCommand[]
const secure = vi.hoisted(() => ({ available: true }))
vi.mock('electron', () => ({ app: { getPath: () => directory }, safeStorage: {
  isEncryptionAvailable: () => secure.available, getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: (s: string) => Buffer.from(s, 'utf8').reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString() } }))

const envelope = (method: string, params = {}, id: number | string = 1) => ({ jsonrpc: '2.0', id, method, params })
const post = (body: unknown, headers = {}) => fetch(url, { method: 'POST', body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, ...headers } })
const rpc = async (method: string, params = {}) => (await post(envelope(method, params))).json()
const call = async (name: string, args = {}) => (await rpc('tools/call', { name, arguments: args })).result

async function command(cmd: EditorCommand): Promise<AgentCommandResult> {
  calls.push(cmd)
  let data: unknown
  switch (cmd.type) {
    case 'get_playhead': data = { currentTime: 1.25, timelineDuration: 3 }; break
    case 'get_project_state': data = { clips: [fixtureClip(source)], subtitles: [{ id: 'cue', startTime: 0, endTime: 1, text: 'Hello' }] }; break
    case 'list_clips': data = [fixtureClip(source)]; break
    case 'list_subtitles': data = [{ id: 'cue', startTime: 0, endTime: 1, text: 'Hello' }]; break
    case 'export_srt': data = '1\n00:00:00,000 --> 00:00:01,000\nHello\n'; break
    case 'get_export_snapshot': {
      const mediaInfo = await getMediaInfo(source)
      data = { schemaVersion: 1, savedAt: new Date().toISOString(), projectSettings: {
        canvas: { preset: 'source', width: 160, height: 96, backgroundColor: '#000000' } },
        videoTrackCount: 1, audioTrackCount: 1, currentTime: 0, linkedGroups: {}, operationsByClip: {},
        clips: [{ id: 'clip-1', groupId: 'group-1', track: 'video', trackIndex: 0, startTime: 0,
          duration: mediaInfo.duration, filePath: source, mediaInfo }] }
      break
    }
  }
  return { ok: true, data, summary: cmd.type, mutated: cmd.type === 'seek', affectedClipIds: [], affectedSubtitleIds: [], canUndo: false }
}

beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'zclip-mcp-'))
  allowed = path.join(directory, 'work')
  sibling = path.join(directory, 'work2')
  await fs.mkdir(allowed)
  await fs.mkdir(sibling)
  source = makeMediaFixture(allowed)
})
beforeEach(async () => {
  events = []
  calls = []
  settings = { ...structuredClone(DEFAULT_AGENT_SETTINGS), mcpEnabled: true, mcpPort: 0, allowedDirectories: [allowed] }
  server = new McpServer({ settings: () => settings, command, version: 'test',
    window: () => ({ isDestroyed: () => false, webContents: { send: vi.fn() } }) as unknown as BrowserWindow }, e => events.push(e))
  url = (await server.start()).url!
  token = await getMcpToken()
})
afterEach(async () => {
  await server.stop()
  await expect(fs.stat(connectionFilePath())).rejects.toMatchObject({ code: 'ENOENT' })
  clearAuthorizedMediaPaths()
})
afterAll(async () => { await fs.rm(directory, { recursive: true, force: true }) })

function rawPost(headers: Record<string, string>, chunks: string[]): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers }, res => { res.resume(); resolve(res.statusCode) })
    req.on('error', reject)
    chunks.forEach(chunk => req.write(chunk))
    req.end()
  })
}

describe('local transport', () => {
  it('enforces loopback host, origin, constant-secret authentication and the body cap', async () => {
    const health = new URL('/health', url)
    expect((await fetch(health)).status).toBe(401)
    expect((await post({}, { Authorization: 'Bearer ' + '0'.repeat(64) })).status).toBe(401)
    expect((await post({}, { Origin: 'null' })).status).toBe(403)
    expect((await rawPost({ Host: 'other.test:' + health.port, Authorization: 'Bearer ' + token }, ['{}']))).toBe(403)
    expect((await fetch(health, { headers: { Authorization: 'Bearer ' + token } })).status).toBe(200)
    const limit = 2 * 1024 ** 2
    expect((await post('x'.repeat(limit))).status).toBe(413)
    expect(await rawPost({ Authorization: 'Bearer ' + token }, ['x'.repeat(limit), 'x'])).toBe(413)
    expect((await fetch(url, { headers: { Authorization: 'Bearer ' + token } })).status).toBe(405)
  })

  it('negotiates protocol versions and handles notifications, resource reads, batches and extensions', async () => {
    for (const version of ['2025-03-26', '2024-11-05', 'future']) {
      const init = await rpc('initialize', { protocolVersion: version })
      expect(init.result.protocolVersion).toBe(version === 'future' ? '2025-03-26' : version)
    }
    const notification = { jsonrpc: '2.0', method: 'notifications/initialized' }
    const response = await post(notification)
    expect(response.status).toBe(202)
    expect(await response.text()).toBe('')
    expect(await rpc('ping')).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
    expect(await (await post([notification, envelope('ping', {}, 'p')])).json()).toEqual([{ jsonrpc: '2.0', id: 'p', result: {} }])
    const tools = (await rpc('tools/list')).result.tools.map((tool: { name: string }) => tool.name)
    expect(tools.sort()).toEqual(['get_project_state', 'list_clips', 'get_playhead', 'probe_media', 'seek', 'select_clips', 'select_all',
      'clear_selection', 'import_media', 'split_clip', 'trim_clip', 'move_clip', 'delete_clips', 'remove_gaps', 'set_clip_operation',
      'add_transition', 'delete_transition', 'add_audio_fade', 'delete_audio_fade', 'set_project_settings', 'batch_edit', 'undo', 'redo',
      'transcribe_clip', 'get_transcript', 'search_transcript', 'inspect_timeline', 'cut_ranges',
      'get_workspace', 'preview_timeline', 'list_media', 'save_project_copy', 'verify_export', 'export_batch', 'cancel_export_job', 'get_export_job',
      'list_subtitles', 'add_subtitle', 'update_subtitle', 'delete_subtitles', 'replace_subtitles', 'set_subtitle_style',
      'import_srt', 'export_srt', 'save_project', 'export_timeline', 'detect_silence', 'analyze_loudness', 'detect_scenes', 'extract_frames'].sort())
    const resources = (await rpc('resources/list')).result.resources
    authorizeMediaPath(source)
    expect(resources).toHaveLength(5)
    expect(resources.map((r: { uri: string }) => r.uri)).toContain('zclip://project/subtitles')
    for (const resource of resources) {
      const [content] = (await rpc('resources/read', { uri: resource.uri })).result.contents
      expect(content).toMatchObject({ uri: resource.uri, mimeType: 'application/json' })
      const data = JSON.parse(content.text)
      if (resource.uri.endsWith('/capabilities')) expect(data).toMatchObject({ readOnlyMode: false, allowedDirectoriesCount: 1 })
      if (resource.uri.endsWith('/state')) expect(data.clips[0].id).toBe('clip-1')
      if (resource.uri.endsWith('/subtitles')) expect(data[0].id).toBe('cue')
    }
    server.registerTool({ name: 'extension', description: 'Test extension', inputSchema: { type: 'object' }, mutating: false }, async () => textResult(42))
    server.registerResource({ uri: 'zclip://test/resource', name: 'Test', description: 'Test resource' }, async () => 42)
    expect((await call('extension')).content).toEqual([{ type: 'text', text: '42' }])
    expect((await rpc('resources/read', { uri: 'zclip://test/resource' })).result.contents[0].text).toBe('42')
  })

  it('exposes raw SRT and subtitle queries in read-only mode, and validates subtitle batch arguments', async () => {
    settings.readOnlyMode = true
    expect((await call('export_srt')).content[0].text).toBe('1\n00:00:00,000 --> 00:00:01,000\nHello\n')
    expect(JSON.parse((await call('list_subtitles', { query: 'hello' })).content[0].text)[0].id).toBe('cue')
    expect(await call('replace_subtitles', { cues: [] })).toMatchObject({ isError: true })
    settings.readOnlyMode = false
    const commands = [{ type: 'add_subtitle', startTime: 1, endTime: 3, text: 'New',
      words: [{ text: 'New', startTime: 1, endTime: 3, confidence: 0.9 }] }, { type: 'set_subtitle_style', style: { marginV: 24 } }]
    await call('batch_edit', { commands })
    expect(calls[calls.length - 1]).toEqual({ type: 'batch_edit', commands })
    expect((await rpc('tools/call', { name: 'set_subtitle_style', arguments: { style: { position: 'left' } } })).error.code).toBe(-32602)
  })

  it('dispatches valid commands, gates mutations and reports both successful and rejected calls', async () => {
    expect(JSON.parse((await call('get_playhead')).content[0].text).currentTime).toBe(1.25)
    await call('seek', { time: 0.5 })
    expect(calls[1]).toEqual({ type: 'seek', time: 0.5 })
    expect((await rpc('tools/call', { name: 'get_playhead', arguments: { type: 'delete_clips' } })).error.code).toBe(-32602)
    settings.readOnlyMode = true
    expect(await call('delete_clips', { clipIds: ['clip-1'] })).toMatchObject({ isError: true })
    expect(await call('batch_edit', { commands: [{ type: 'seek', time: 1 }] })).toMatchObject({ isError: true })
    expect(calls).toHaveLength(2)
    expect(events.map(e => e.type)).toEqual(['start', 'complete', 'start', 'complete', 'start', 'error', 'start', 'error', 'start', 'error'])
    expect(events[2].entry.id).toBe(events[3].entry.id)
    expect(events[3].entry).toMatchObject({ mutated: true, source: 'mcp', status: 'success' })
  })

  it('runs the standalone stdio bridge and emits exactly the HTTP replies through EOF', async () => {
    const messages = [envelope('initialize', { protocolVersion: '2025-03-26' }), { jsonrpc: '2.0', method: 'notifications/initialized' },
      envelope('tools/list', {}, 2), envelope('tools/call', { name: 'get_playhead' }, 'three')]
    const expected = []
    for (const msg of messages.filter(m => 'id' in m)) expected.push(await (await post(msg)).json())
    async function stdio(connectionFile: string) {
      const child = spawn(process.execPath, ['scripts/zclip-mcp-stdio.mjs'], { windowsHide: true, env: {
        ...process.env, ZCLIP_MCP_CONNECTION_FILE: connectionFile, ZCLIP_MCP_URL: '', ZCLIP_MCP_TOKEN: '' } })
      let output = '', errors = ''
      child.stdout.setEncoding('utf8').on('data', s => { output += s })
      child.stderr.setEncoding('utf8').on('data', s => { errors += s })
      const closed = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', resolve) })
      child.stdin.end(messages.map(m => JSON.stringify(m)).join('\n') + '\n')
      expect(await closed, errors).toBe(0)
      return output.trim().split('\n').map(s => JSON.parse(s))
    }
    expect(await stdio(connectionFilePath())).toEqual(expected)
    expect((await stdio(path.join(directory, 'missing.json'))).map(r => [r.id, r.error.code])).toEqual([[1, -32000], [2, -32000], ['three', -32000]])
  })
})

describe('media capabilities', () => {
  it('transcribes, reads, searches and publishes cached transcripts, with optional single-step subtitle edits', async () => {
    const asr = createServer((req, res) => {
      req.resume()
      req.on('end', () => res.end(JSON.stringify({ segments: [{ start: 0, end: 2.5, text: 'Hello there',
        words: [{ start: 0.5, end: 1, word: 'Hello' }] }] })))
    })
    await new Promise<void>(resolve => asr.listen(0, '127.0.0.1', resolve))
    settings.transcription = { ...settings.transcription, engine: 'local-http',
      localHttpUrl: 'http://127.0.0.1:' + (asr.address() as AddressInfo).port }
    const data = async (name: string, args = {}) => {
      const result = await call(name, args)
      expect(result.isError, result.content[0].text).toBeUndefined()
      return JSON.parse(result.content[0].text)
    }
    try {
      expect(await data('get_transcript', { filePath: source })).toMatchObject({ cached: false, message: expect.any(String) })
      settings.readOnlyMode = true
      expect(await call('transcribe_clip', { clipId: 'clip-1', addToSubtitles: true })).toMatchObject({ isError: true })
      expect(await data('transcribe_clip', { clipId: 'clip-1' })).toMatchObject({ cached: false, fullText: 'Hello there' })
      expect(await data('get_transcript', { clipId: 'clip-1' })).toMatchObject({ cached: true, clipId: 'clip-1' })
      expect(await data('search_transcript', { query: 'hello' })).toMatchObject([
        { source: 'subtitle', timelineStart: 0 }, { source: 'transcript', mediaStart: 0.5, timelineStart: 10, timelineEnd: 10.25 }])
      const resource = (await rpc('resources/read', { uri: 'zclip://project/transcripts' })).result
      expect(JSON.parse(resource.contents[0].text)).toMatchObject([{ clipId: 'clip-1', fullText: 'Hello there' }])
      settings.readOnlyMode = false
      const cue = { clipId: 'clip-1', text: 'Hello there', startTime: 10, endTime: 11,
        words: [{ text: 'Hello', startTime: 10, endTime: 10.25 }] }
      await data('transcribe_clip', { filePath: source, addToSubtitles: true })
      expect(calls[calls.length - 1]).toEqual({ type: 'batch_edit', commands: [{ type: 'add_subtitle', ...cue }] })
      await data('transcribe_clip', { clipId: 'clip-1', addToSubtitles: true, replaceSubtitles: true })
      expect(calls[calls.length - 1]).toEqual({ type: 'replace_subtitles', cues: [cue] })
      const outsideTimeline = path.join(allowed, 'dialogue.mkv')
      await fs.copyFile(source, outsideTimeline)
      await data('transcribe_clip', { filePath: outsideTimeline, addToSubtitles: true })
      expect(calls[calls.length - 1]).toMatchObject({ type: 'batch_edit', commands: [{ type: 'add_subtitle', startTime: 0, endTime: 2.5 }] })
    } finally { await new Promise<void>(resolve => asr.close(() => resolve())) }
  })

  it('checks canonical directory boundaries including missing parents, traversal and junctions', async () => {
    const dirs = [allowed]
    expect(await isPathWithinAllowedDirectories(path.join(allowed, 'new', 'nested', 'out.wav'), dirs)).toBe(true)
    expect(await isPathWithinAllowedDirectories(path.join(sibling, 'out.wav'), dirs)).toBe(false)
    expect(await isPathWithinAllowedDirectories(allowed + path.sep + '..' + path.sep + 'work2' + path.sep + 'out.wav', dirs)).toBe(false)
    const alias = path.join(allowed, 'outside')
    await fs.symlink(sibling, alias, 'junction')
    expect(await isPathWithinAllowedDirectories(path.join(alias, 'missing.wav'), dirs)).toBe(false)
  })

  it('requires every import path to pass before granting access and authorizes analysis sources', async () => {
    const outside = path.join(sibling, 'outside.mkv')
    await fs.copyFile(source, outside)
    expect(await call('import_media', { filePaths: [source, outside] })).toMatchObject({ isError: true })
    expect(isMediaPathAuthorized(await fs.realpath(source))).toBe(false)
    expect(await call('probe_media', { filePath: outside })).toMatchObject({ isError: true })
    expect(await call('import_media', { filePaths: [source] })).not.toHaveProperty('isError')
    expect(isMediaPathAuthorized(await fs.realpath(source))).toBe(true)
    expect(calls[0]).toEqual({ type: 'import_media', filePaths: [await fs.realpath(source)] })
    expect(JSON.parse((await call('probe_media', { filePath: source })).content[0].text).hasVideo).toBe(true)
    authorizeMediaPath(outside)
    expect((await call('probe_media', { filePath: outside })).isError).toBeUndefined()
    settings.allowedDirectories = []
    const { content } = await call('extract_frames', { clipId: 'clip-1', count: 1 })
    expect(content).toHaveLength(2)
    const frame = JSON.parse(content[0].text).frames[0]
    expect(frame).not.toHaveProperty('base64')
    expect(frame.timelineTime).toBe(10.5)
    expect(content[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' })
    expect(Buffer.from(content[1].data, 'base64').readUInt16BE(0)).toBe(0xffd8)
    expect((await call('extract_frames', { clipId: 'clip-1', count: 1, includeImages: false })).content).toHaveLength(1)
  })

  it('allows scoped reads, dry runs and composited preview, without committing or writing in read-only mode', async () => {
    authorizeMediaPath(source)
    settings.readOnlyMode = true
    const commands = [{ type:'cut_ranges', clipId:'clip-1', ranges:[{startTime:0.5,endTime:1}] }]
    expect((await call('list_media',{directory:sibling})).isError).toBe(true)
    const page = JSON.parse((await call('list_media',{directory:allowed,limit:1})).content[0].text)
    expect(page.names).toHaveLength(1)
    expect((await call('batch_edit',{commands,dryRun:true})).isError).toBeUndefined()
    expect((await call('batch_edit',{commands})).isError).toBe(true)
    expect((await call('save_project_copy',{outputPath:path.join(allowed,'bad.zclip')})).isError).toBe(true)
    const preview = await call('preview_timeline',{commands,timestamps:[0.5,2]})
    expect(preview.isError,preview.content[0].text).toBeUndefined()
    expect(preview.content.map((item: {type:string}) => item.type)).toEqual(['text','image','image'])
    expect(calls.at(-1)).toMatchObject({type:'get_export_snapshot',commitDrafts:false,previewCommands:commands})
    expect((await call('preview_timeline',{timestamps:[10]})).isError).toBe(true)
    const verify = await call('verify_export',{filePath:source,maxBytes:10,expectedDuration:100,requireSubtitles:true})
    expect(JSON.parse(verify.content[0].text)).toMatchObject({
      ok:false, issues:['duration mismatch','size exceeded','missing subtitle']
    })
  }, 30000)

  it('preflights every batch output before creating any file and refuses directory escapes', async () => {
    authorizeMediaPath(source)
    const options = { format:'mp4',resolution:'original',quality:'medium',outputPath:path.join(allowed,'newfile.mp4') }
    expect((await call('export_batch',{jobs:[options,{...options,outputPath:path.join(sibling,'bad.mp4')}]})).isError).toBe(true)
    for (const invalid of [options, {...options, outputPath:path.join(allowed,'out.mp4'),range:{startTime:0,endTime:200}}]) {
      const queued = await call('export_batch',{jobs:[options,invalid]})
      expect(queued.isError,queued.content[0].text).toBeUndefined()
      const {id} = JSON.parse(queued.content[0].text)
      await vi.waitFor(async () => {
        const job = JSON.parse((await call('get_export_job',{id})).content[0].text)
        expect(job).toMatchObject({status:'failed',current:0})
      }, {timeout:5000})
      await expect(fs.stat(options.outputPath)).rejects.toMatchObject({code:'ENOENT'})
    }
  })

  it('exports a live timeline and rejects invalid options, source files and hard-link aliases', async () => {
    authorizeMediaPath(source)
    const options = { format: 'wav', resolution: 'original', quality: 'medium', outputPath: path.join(allowed, 'new', 'sound.wav') }
    expect((await call('export_timeline', { ...options, format: 'mkv', outputPath: source })).isError).toBe(true)
    const alias = path.join(allowed, 'alias.mkv')
    await fs.link(source, alias)
    expect((await call('export_timeline', { ...options, format: 'mkv', outputPath: alias })).isError).toBe(true)
    expect((await call('export_timeline', { ...options, customOptions: { crf: 100 } })).isError).toBe(true)
    expect((await call('export_timeline', { ...options, outputPath: path.join(sibling, 'x.wav') })).isError).toBe(true)
    const result = await call('export_timeline', options)
    expect(result.isError, result.content[0].text).toBeUndefined()
    const info = JSON.parse(result.content[0].text)
    expect(info.outputPath).toBe(await fs.realpath(options.outputPath))
    expect(info.fileSize).toBe((await fs.stat(info.outputPath)).size)
    expect(info.fileSize).toBeGreaterThan(44)
    expect(info.durationMs).toBeGreaterThan(0)
    expect((await fs.readFile(info.outputPath)).toString('ascii', 0, 4)).toBe('RIFF')
  })
})

it('persists strict settings and secrets separately, rotates discovery credentials and generates client configs', async () => {
  expect(await loadAgentSettings()).toEqual(DEFAULT_AGENT_SETTINGS)
  expect(validateAgentSettings({ mcpPort: 1 }).mcpPort).toBe(1024)
  expect(validateAgentSettings({ mcpPort: 70000 }).mcpPort).toBe(65535)
  expect(() => validateAgentSettings({ mcpEnabled: 1 })).toThrow()
  expect(() => validateAgentSettings({ assistant: { apiKey: 'bad' } })).toThrow()
  await saveAgentSettings(settings)
  expect(await loadAgentSettings()).toEqual(settings)
  await setAssistantApiKey('secret-example')
  expect(await hasAssistantApiKey()).toBe(true)
  expect(await getAssistantApiKey()).toBe('secret-example')
  expect(await fs.readFile(path.join(directory, 'assistant-key.dat'), 'utf8')).not.toContain('secret-example')
  secure.available = false
  try { await expect(setAssistantApiKey('new-key')).rejects.toThrow() } finally { secure.available = true }
  await clearAssistantApiKey()
  expect(await hasAssistantApiKey()).toBe(false)
  expect(await getAssistantApiKey()).toBeNull()
  expect(token).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.parse(await fs.readFile(connectionFilePath(), 'utf8'))).toMatchObject({ token, url, pid: process.pid, protocolVersion: '2025-03-26' })
  const configs = await getMcpClientConfigSnippets(server.getStatus(), path.resolve('scripts/zclip-mcp-stdio.mjs'))
  expect(Object.keys(configs).sort()).toEqual(['claudeCode', 'claudeDesktop', 'codex', 'cursor', 'streamableHttp'])
  expect(JSON.parse(configs.streamableHttp).mcpServers.zclip.headers.Authorization).toBe('Bearer ' + token)
  await server.stop()
  expect(await rotateMcpToken()).not.toBe(token)
  url = (await server.start()).url!
  expect((await post(envelope('ping'))).status).toBe(401)
  token = await getMcpToken()
  expect((await post(envelope('ping'))).status).toBe(200)
})
