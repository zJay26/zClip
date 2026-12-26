import { app, BrowserWindow, clipboard, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { IPC_CHANNELS as C } from '../../shared/types'
import { DEFAULT_AGENT_SETTINGS, type AgentCommandResult, type AgentSettings, type EditorCommand } from '../../shared/agent-types'
import { assertNonEmptyString, assertPlainObject, assertTrustedIpcEvent } from '../security/ipc-security'
import { assertAuthorizedMediaPath } from '../security/media-access'
import { clearAssistantApiKey, getMcpClientConfigSnippets, hasAssistantApiKey, loadAgentSettings,
  saveAgentSettings, setAssistantApiKey, validateAgentSettings } from '../services/mcp-config'
import type { McpClientConfigs, TranscriptionOptions, TranscriptSearchOptions } from '../../shared/agent-types'
import { isSubtitleCueList } from '../../shared/project-validation'
import { detectTranscriptionEngines, transcribeMedia, getCachedTranscript, searchTranscriptsAndSubtitles } from '../services/transcription-service'
import { queuedAtomicWrite } from '../services/project-files'
import { McpServer } from '../services/mcp-server'
import { cancelAssistantRun, runAssistantPrompt, testAssistantConnection } from '../services/ai-assistant'
import { analyzeLoudness, detectScenes, detectSilence, extractFrames } from '../services/media-analysis'

let server: McpServer
let settings: AgentSettings = structuredClone(DEFAULT_AGENT_SETTINGS)
let queue: Promise<unknown> = Promise.resolve()
let shuttingDown = false
const shutdown = new AbortController()
function serialize<T>(work: () => Promise<T>) {
  const task = queue.then(work)
  queue = task.catch(() => {})
  return task
}

export function initializeAgentManager() {
  return serialize(async () => {
    settings = await loadAgentSettings()
    await server.stop() // Clean up discovery data left by an interrupted session.
    if (settings.mcpEnabled) await server.start()
  })
}
export function stopAgentManager() {
  shuttingDown = true
  shutdown.abort()
  return serialize(async () => { await server?.stop() })
}

async function publicSettings(): Promise<AgentSettings> {
  return { ...settings, assistant: { ...settings.assistant, hasApiKey: await hasAssistantApiKey() } }
}

async function applySettings(patch: unknown) {
  if (shuttingDown) throw new Error('zClip is closing')
  const next = validateAgentSettings(patch, settings)
  await saveAgentSettings(next)
  const restart = next.mcpPort !== settings.mcpPort
  const statusChanged = settings.readOnlyMode !== next.readOnlyMode || settings.mcpEnabled !== next.mcpEnabled
  settings = next
  if (!next.assistant.enabled) cancelAssistantRun()
  const status = server.getStatus()
  if ((status.running && (restart || !next.mcpEnabled)) || (!next.mcpEnabled && status.lastError)) await server.stop()
  if (next.mcpEnabled && !server.getStatus().running) await server.start()
  else if (statusChanged) server.publishStatus()
  return publicSettings()
}

interface Pending {
  senderId: number
  resolve(result: AgentCommandResult): void
  reject(error: Error): void
}
const pending = new Map<string, Pending>()
const tracked = new WeakSet<BrowserWindow>()
function sendCommand(win: BrowserWindow, command: EditorCommand, signal: AbortSignal): Promise<AgentCommandResult> {
  signal.throwIfAborted()
  const sender = win.webContents
  const senderId = sender.id
  if (!tracked.has(win)) {
    tracked.add(win)
    const cancel = () => pending.forEach(p => {
      if (p.senderId === senderId) p.reject(new Error('Editor window closed or reloaded'))
    })
    win.once('closed', cancel)
    sender.on('did-start-loading', cancel)
    sender.on('render-process-gone', cancel)
  }
  return new Promise((resolve, reject) => {
    const id = randomUUID()
    const cancelRequest = (reason: string) => {
      finish(() => reject(new Error(reason)))
      if (!win.isDestroyed() && !sender.isDestroyed()) sender.send(C.AGENT_COMMAND_CANCEL, id)
    }
    const abort = () => cancelRequest('Editor request cancelled')
    const timeout = setTimeout(() => cancelRequest('Editor command timed out'), 60000)
    function finish(done: () => void) {
      clearTimeout(timeout)
      pending.delete(id)
      signal.removeEventListener('abort', abort)
      done()
    }
    pending.set(id, { senderId, resolve: result => finish(() => resolve(result)), reject: error => finish(() => reject(error)) })
    signal.addEventListener('abort', abort, { once: true })
    try { sender.send(C.AGENT_COMMAND_REQUEST, id, command) } catch (error) { finish(() => reject(error)) }
  })
}

export function registerAgentHandlers(getWindow: () => BrowserWindow | null): void {
  function window() {
    const win = getWindow()
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) throw new Error('The zClip editor is not ready')
    return win
  }
  function push(channel: string, payload: unknown) {
    const win = getWindow()
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload)
  }
  server = new McpServer({ settings: () => settings, version: app.getVersion(), window,
    command: (cmd, signal) => sendCommand(window(), cmd, signal) },
  event => push(C.AGENT_ACTIVITY, event), status => push(C.AGENT_STATUS_CHANGED, status))

  function handle<Args extends unknown[]>(channel: string, handler: (...args: Args) => unknown) {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: Args) => {
      assertTrustedIpcEvent(event)
      if (shuttingDown) throw new Error('zClip is closing')
      return handler(...args)
    })
  }
  handle(C.AGENT_GET_SETTINGS, publicSettings)
  handle(C.AGENT_UPDATE_SETTINGS, (patch: unknown) => serialize(async () => {
    assertPlainObject(patch, 'settings')
    if ('allowedDirectories' in patch) throw new Error('Use the folder picker to grant access')
    return applySettings(patch)
  }))
  handle(C.AGENT_GET_MCP_STATUS, () => server.getStatus())
  handle(C.AGENT_ROTATE_MCP_TOKEN, () => serialize(() => server.rotateToken()))
  function clientConfigs() {
    const script = app.isPackaged ? path.join(process.resourcesPath, 'mcp', 'zclip-mcp-stdio.mjs')
      : path.join(app.getAppPath(), 'scripts', 'zclip-mcp-stdio.mjs')
    return getMcpClientConfigSnippets(server.getStatus(), script)
  }
  handle(C.AGENT_GET_MCP_CLIENT_CONFIGS, () => serialize(clientConfigs))
  handle(C.AGENT_COPY_MCP_CLIENT_CONFIG, (client: keyof McpClientConfigs) => serialize(async () => {
    const configs = await clientConfigs()
    if (!Object.prototype.hasOwnProperty.call(configs, client) || !configs[client]) throw new Error('MCP client configuration unavailable')
    clipboard.writeText(configs[client])
  }))
  handle(C.AGENT_ADD_ALLOWED_DIRECTORY, async () => {
    const result = await dialog.showOpenDialog(window(), { properties: ['openDirectory'] })
    if (result.canceled || !result.filePaths[0]) return publicSettings()
    const real = await fs.realpath(result.filePaths[0])
    if (!(await fs.stat(real)).isDirectory()) throw new Error('Expected a directory')
    return serialize(() => applySettings({ allowedDirectories: [...settings.allowedDirectories, real] }))
  })
  handle(C.AGENT_REMOVE_ALLOWED_DIRECTORY, (dir: string) => serialize(async () => {
    assertNonEmptyString(dir, 'directory')
    return applySettings({ allowedDirectories: settings.allowedDirectories.filter(item => item !== dir) })
  }))
  handle(C.AGENT_SET_ASSISTANT_API_KEY, (key: string) => serialize(async () => { await setAssistantApiKey(key); return publicSettings() }))
  handle(C.AGENT_CLEAR_ASSISTANT_API_KEY, () => serialize(async () => { await clearAssistantApiKey(); return publicSettings() }))
  handle(C.AGENT_TEST_ASSISTANT, () => testAssistantConnection(settings))
  handle(C.AGENT_CANCEL_ASSISTANT, cancelAssistantRun)
  handle(C.AGENT_RUN_ASSISTANT, async (request: unknown) => {
    assertPlainObject(request, 'assistant request')
    assertNonEmptyString(request.prompt, 'prompt')
    const sender = window().webContents
    const lifetime = new AbortController()
    const abort = () => lifetime.abort(new Error('Editor window closed or reloaded'))
    sender.once('did-start-loading', abort)
    sender.once('destroyed', abort)
    try {
      return await runAssistantPrompt({ prompt: request.prompt }, settings, server, AbortSignal.any([shutdown.signal, lifetime.signal]))
    } finally {
      sender.off('did-start-loading', abort)
      sender.off('destroyed', abort)
    }
  })

  handle(C.AGENT_DETECT_TRANSCRIPTION_ENGINES, () => detectTranscriptionEngines(settings.transcription))
  async function pickTranscriptionFile(name: string, extensions: string[]) {
    const result = await dialog.showOpenDialog(window(), { properties: ['openFile'],
      filters: [{ name, extensions }, { name: '*', extensions: ['*'] }] })
    return result.canceled ? null : result.filePaths[0] ?? null
  }
  handle(C.AGENT_PICK_TRANSCRIPTION_BINARY, () => pickTranscriptionFile('Whisper CLI', ['exe', 'cmd', 'bat']))
  handle(C.AGENT_PICK_TRANSCRIPTION_MODEL, () => pickTranscriptionFile('Whisper model', ['bin', 'gguf', 'pt']))
  handle(C.AGENT_TRANSCRIBE_MEDIA, async (file: string, options: TranscriptionOptions = {}) => {
    assertNonEmptyString(file, 'filePath')
    assertPlainObject(options as unknown, 'options')
    const filePath = await assertAuthorizedMediaPath(file)
    if (options.clip && await assertAuthorizedMediaPath(options.clip.filePath) !== filePath) throw new Error('Clip source mismatch')
    return transcribeMedia(filePath, { clip: options.clip, language: options.language, config: settings.transcription, signal: shutdown.signal })
  })
  handle(C.AGENT_GET_TRANSCRIPT, async (file: string) => {
    assertNonEmptyString(file, 'filePath')
    return getCachedTranscript(await assertAuthorizedMediaPath(file))
  })
  handle(C.AGENT_SEARCH_TRANSCRIPT, async (options: TranscriptSearchOptions) => {
    assertPlainObject(options, 'options')
    if (!Array.isArray(options.clips) || !isSubtitleCueList(options.subtitles)) throw new Error('Invalid transcript search input')
    const clips = []
    for (const clip of options.clips) {
      if (!clip || ![clip.startTime, clip.trimStart, clip.trimEnd, clip.speedRate].every(Number.isFinite) || clip.speedRate <= 0) {
        throw new Error('Invalid transcript search clip')
      }
      clips.push({ ...clip, filePath: await assertAuthorizedMediaPath(clip.filePath) })
    }
    return searchTranscriptsAndSubtitles({ ...options, clips })
  })
  const subtitleLimit = 10 * 1024 * 1024
  handle(C.SUBTITLE_IMPORT, async () => {
    const result = await dialog.showOpenDialog(window(), { properties: ['openFile'], filters: [{ name: 'SRT / WebVTT', extensions: ['srt', 'vtt'] }] })
    if (result.canceled || !result.filePaths[0]) return null
    const file = result.filePaths[0]
    const format = path.extname(file).slice(1).toLowerCase()
    if (format !== 'srt' && format !== 'vtt') throw new Error('Choose an SRT or WebVTT file')
    const handle = await fs.open(file, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > subtitleLimit) throw new Error('Subtitle file exceeds 10 MB or is not a file')
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of handle.createReadStream({ autoClose: false, end: subtitleLimit })) {
        size += chunk.length
        if (size > subtitleLimit) throw new Error('Subtitle file exceeds 10 MB')
        chunks.push(chunk)
      }
      return { format, content: new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)) }
    } finally { await handle.close() }
  })
  handle(C.SUBTITLE_EXPORT, async (defaultName: string, content: string) => {
    assertNonEmptyString(defaultName, 'defaultName')
    if (typeof content !== 'string') throw new Error('Expected SRT text')
    const result = await dialog.showSaveDialog(window(), { defaultPath: path.basename(defaultName, '.srt') + '.srt',
      filters: [{ name: 'SubRip', extensions: ['srt'] }] })
    if (result.canceled || !result.filePath) return null
    if (path.extname(result.filePath).toLowerCase() !== '.srt') throw new Error('Choose an .srt output file')
    await queuedAtomicWrite(result.filePath, content)
    return result.filePath
  })

  for (const [channel, analyze] of [
    [C.AGENT_ANALYZE_SILENCE, detectSilence], [C.AGENT_ANALYZE_LOUDNESS, analyzeLoudness],
    [C.AGENT_DETECT_SCENES, detectScenes], [C.AGENT_EXTRACT_FRAMES, extractFrames]
  ] as const) {
    handle(channel, async (file: string, options: Record<string, unknown> = {}) => {
      assertNonEmptyString(file, 'filePath')
      assertPlainObject(options, 'options')
      return analyze(await assertAuthorizedMediaPath(file), { ...options, signal: shutdown.signal })
    })
  }
  ipcMain.on(C.AGENT_COMMAND_RESPONSE, (event, id: string, result: AgentCommandResult) => {
    try { assertTrustedIpcEvent(event) } catch { return }
    const request = pending.get(id)
    if (!request || request.senderId !== event.sender.id) return
    if (!result || typeof result.ok !== 'boolean' || typeof result.summary !== 'string') request.reject(new Error('Invalid editor response'))
    else request.resolve(result)
  })
}
