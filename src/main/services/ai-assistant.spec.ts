// @vitest-environment node
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_SETTINGS, type AgentActivityEvent, type AgentCommandResult, type EditorCommand } from '../../shared/agent-types'
import { fixtureClip } from '../test/media-fixture'
import { cancelAssistantRun, resolvePromptAnchors, runAssistantPrompt, testAssistantConnection } from './ai-assistant'
import { getAssistantApiKey } from './mcp-config'
import { McpRegistry } from './mcp-registry'
import { registerBuiltinTools } from './mcp-tools'

vi.mock('./mcp-config', async importOriginal => ({
  ...await importOriginal<typeof import('./mcp-config')>(), getAssistantApiKey: vi.fn()
}))
vi.mock('electron', () => ({ app: { isPackaged: false }, safeStorage: {} }))

const clip = fixtureClip('opening scene.mp4')
const state = { clips: [clip, { ...clip, id: 'second' }], currentTime: 10.625, selectedClipIds: [clip.id] }
const range = { id: clip.id, fileName: clip.fileName, startTime: 10, timelineEnd: 11 }

it('resolves exact playhead, selection, quoted names, duplicate filenames, IDs and missing mentions', () => {
  expect(resolvePromptAnchors('剪 @selected 于 @playhead，检查 @clip:"opening scene.mp4" @clip:second @clip:missing.mp4.', state))
    .toEqual({ playhead: 10.625, selected: [range], clips: [
      { mention: 'opening scene.mp4', matches: [range, { ...range, id: 'second' }] },
      { mention: 'second', matches: [{ ...range, id: 'second' }] }, { mention: 'missing.mp4', matches: [] }
    ] })
  expect(resolvePromptAnchors('@clip:shot.mp4', { ...state, clips: [{ ...clip, fileName: 'shot.mp4' }] }).clips?.[0].matches[0].id).toBe(clip.id)
  expect(resolvePromptAnchors('No anchors', state)).toEqual({})
  expect(resolvePromptAnchors('Inspect @clip:opening scene.mp4.', state).clips?.[0].matches).toHaveLength(2)
})

interface ChatBody {
  messages: Array<{ role: string; content: string; tool_call_id?: string }>
  tools: Array<{ type: string; function: { name: string; parameters: unknown } }>
  tool_choice?: string
}
const toolCall = (name: string, args: object) => ({ content: null, tool_calls: [{ id: name + '-id', type: 'function',
  function: { name, arguments: JSON.stringify(args) } }] })
const split = toolCall('split_clip', { clipId: clip.id, time: state.currentTime })
const chat = (message: unknown) => ({ choices: [{ message }] })

describe('OpenAI-compatible assistant over loopback HTTP', () => {
  let server: ReturnType<typeof createServer>
  let settings = structuredClone(DEFAULT_AGENT_SETTINGS)
  let registry: McpRegistry
  let events: AgentActivityEvent[]
  let commands: EditorCommand[]
  let requests: Array<{ path?: string; method?: string; authorization?: string; body?: ChatBody }>
  let respond: (res: ServerResponse) => void
  const run = (prompt = 'Edit', signal?: AbortSignal) => runAssistantPrompt({ prompt }, settings, registry, signal)
  const send = (data: unknown, status = 200) => (res: ServerResponse) => {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(data))
  }
  beforeEach(async () => {
    events = []
    commands = []
    requests = []
    vi.mocked(getAssistantApiKey).mockResolvedValue(null)
    respond = send(chat({ content: 'Done' }))
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      const raw = Buffer.concat(chunks).toString()
      requests.push({ path: req.url, method: req.method, authorization: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined })
      respond(res)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    settings = { ...structuredClone(DEFAULT_AGENT_SETTINGS),
      assistant: { enabled: true, baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1/', model: 'local-editor' } }
    registry = new McpRegistry(() => settings, event => events.push(event))
    registerBuiltinTools(registry, { version: 'test', settings: () => settings, window: () => { throw new Error('Unexpected window') },
      command: async (cmd): Promise<AgentCommandResult> => {
        commands.push(cmd)
        const edited = cmd.type === 'split_clip'
        return { ok: true, data: edited ? { createdClipIds: ['tail'] } : state, mutated: edited,
          summary: edited ? 'Split opening scene' : 'Read project state', affectedClipIds: edited ? [clip.id, 'tail'] : [],
          affectedSubtitleIds: [], canUndo: edited }
      } })
  })
  afterEach(async () => {
    cancelAssistantRun()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  it('sends anchor context and real tool schemas, feeds back tool results, and publishes assistant activity', async () => {
    const replies = [toolCall('get_project_state', {}), split, { content: 'Split at 10.625 seconds.' }]
    respond = res => send(chat(replies.shift()))(res)
    const result = await run('Split @selected at @playhead')
    expect(result).toEqual({ ok: true, mutated: true, reply: 'Split at 10.625 seconds.', steps: [
      { tool: 'get_project_state', ok: true, mutated: false, summary: 'Read project state' },
      { tool: 'split_clip', ok: true, mutated: true, summary: 'Split opening scene' }
    ] })
    expect(requests.map(r => [r.method, r.path, r.authorization])).toEqual(Array(3).fill(['POST', '/v1/chat/completions', undefined]))
    const first = requests[0].body!
    expect(first.messages[1].content).toContain(JSON.stringify({ playhead: 10.625, selected: [range] }))
    expect(first.tools).toContainEqual(expect.objectContaining({ type: 'function', function: expect.objectContaining({
      name: 'split_clip', parameters: expect.objectContaining({ type: 'object', required: ['time'] }) }) }))
    expect(requests[1].body!.messages.slice(-1)[0]).toMatchObject({ role: 'tool', tool_call_id: 'get_project_state-id', content: JSON.stringify(state) })
    expect(requests[2].body!.messages.slice(-1)[0]?.content).toContain('tail')
    expect(commands.slice(-1)[0]).toEqual({ type: 'split_clip', clipId: clip.id, time: state.currentTime })
    expect(events.map(e => [e.type, e.entry.source])).toEqual(['start', 'complete', 'start', 'complete'].map(type => [type, 'assistant']))
    expect(events.slice(-1)[0]?.entry).toMatchObject({ mutated: true, affectedClipIds: [clip.id, 'tail'] })
  })

  it('enforces registry read-only mode and reports the rejected step back to the model', async () => {
    settings.readOnlyMode = true
    respond = res => send(chat(requests.length === 1 ? split : { content: 'Read-only mode prevented the edit.' }))(res)
    expect(await run()).toMatchObject({ mutated: false, steps: [{ ok: false, mutated: false, summary: 'Read-only mode is enabled' }] })
    expect(commands).toEqual([])
    expect(events.slice(-1)[0]).toMatchObject({ type: 'error', entry: { source: 'assistant' } })
    expect(requests[1].body!.messages.slice(-1)[0]?.content).toMatch(/Read-only/)
  })

  it.each(['signal', 'cancel button'])('cancels an in-flight completion via %s and preserves completed edits', async mode => {
    const controller = new AbortController()
    let waiting!: () => void
    const pending = new Promise<void>(resolve => { waiting = resolve })
    respond = res => { if (requests.length === 1) send(chat(split))(res); else waiting() }
    const result = run('Edit', controller.signal)
    await pending
    expect(await run()).toMatchObject({ ok: false, error: expect.stringContaining('active') })
    if (mode === 'signal') controller.abort(new Error('User cancelled'))
    else cancelAssistantRun()
    expect(await result).toMatchObject({ ok: false, mutated: true, error: expect.stringMatching(/cancelled/i), steps: [{ tool: 'split_clip' }] })
    respond = send(chat({ content: 'Ready' }))
    expect((await run()).reply).toBe('Ready')
  })

  it('executes at most eight tool rounds', async () => {
    respond = send(chat(toolCall('get_project_state', {})))
    expect(await run()).toMatchObject({ ok: false, error: expect.stringContaining('eight-round') })
    expect(commands).toHaveLength(8)
    expect(requests.slice(-1)[0]?.body?.tool_choice).toBe('none')
  })

  it('validates opt-in, model and endpoint before sending a prompt', async () => {
    settings.assistant.enabled = false
    expect((await run()).ok).toBe(false)
    settings.assistant.enabled = true
    settings.assistant.model = ' '
    expect((await run()).ok).toBe(false)
    settings.assistant.model = 'test'
    settings.assistant.baseUrl = 'file:///models'
    expect((await run()).ok).toBe(false)
    expect(requests).toEqual([])
  })

  it('tests authenticated GET /models, status errors, malformed responses and chat-only servers', async () => {
    vi.mocked(getAssistantApiKey).mockResolvedValue('test-only')
    respond = send({ data: [] })
    expect(await testAssistantConnection(settings)).toEqual({ ok: true, latencyMs: expect.any(Number), message: 'Connected' })
    expect(requests[0]).toMatchObject({ method: 'GET', path: '/v1/models', authorization: 'Bearer test-only' })
    respond = send({}, 401)
    expect(await testAssistantConnection(settings)).toMatchObject({ ok: false, message: expect.stringContaining('401') })
    respond = send({})
    expect((await testAssistantConnection(settings)).ok).toBe(false)
    respond = res => requests.slice(-1)[0]?.method === 'GET' ? send({}, 405)(res) : send(chat({ content: 'OK' }))(res)
    expect((await testAssistantConnection(settings)).ok).toBe(true)
    expect(requests.slice(-1)[0]?.body?.tools).toBeUndefined()
  })

  it('rejects redirects without forwarding credentials', async () => {
    vi.mocked(getAssistantApiKey).mockResolvedValue('test-only')
    respond = res => { res.writeHead(307, { Location: '/redirect-target' }); res.end() }
    expect((await run()).ok).toBe(false)
    expect((await testAssistantConnection(settings)).ok).toBe(false)
    expect(requests.map(r => r.path)).toEqual(['/v1/chat/completions', '/v1/models'])
  })
})
