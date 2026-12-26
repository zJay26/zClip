// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import { IPC_CHANNELS as C } from '../../shared/types'
import type { McpServerStatus } from '../../shared/agent-types'
import { registerTrustedWebContents, PRODUCTION_RENDERER_URL } from '../security/ipc-security'
import { authorizeMediaPath, clearAuthorizedMediaPaths } from '../security/media-access'
import { fixtureClip } from '../test/media-fixture'
import { registerAgentHandlers } from './agent'

let dir: string
const native = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
  open: vi.fn(), save: vi.fn(), copy: vi.fn(), win: { isDestroyed: () => false, webContents: { isDestroyed: () => false, send: vi.fn() } }
}))
vi.mock('electron', () => ({
  app: { getPath: () => dir, getAppPath: () => dir, getVersion: () => 'test', isPackaged: false },
  clipboard: { writeText: native.copy },
  dialog: { showOpenDialog: native.open, showSaveDialog: native.save },
  ipcMain: { handle: (channel: string, handler: () => unknown) => native.handlers.set(channel, handler), on: vi.fn() },
  BrowserWindow: { fromWebContents: () => native.win }
}))
const frame = { url: PRODUCTION_RENDERER_URL }
const sender = { id: 1, mainFrame: frame } as WebContents
const event = { sender, senderFrame: frame } as IpcMainInvokeEvent
const invoke = async (channel: string, ...args: unknown[]) => native.handlers.get(channel)!(event, ...args)
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zclip-subtitle-ipc-'))
  registerTrustedWebContents(sender)
  registerAgentHandlers(() => native.win as unknown as BrowserWindow)
})
beforeEach(() => { native.open.mockReset(); native.save.mockReset(); clearAuthorizedMediaPaths() })
afterAll(async () => { await fs.rm(dir, { recursive: true, force: true }) })

it('rejects untrusted frames on every new channel and checks each media source before accessing its transcript', async () => {
  for (const channel of [C.AGENT_DETECT_TRANSCRIPTION_ENGINES, C.AGENT_GET_TRANSCRIPT, C.AGENT_SEARCH_TRANSCRIPT,
    C.AGENT_TRANSCRIBE_MEDIA, C.SUBTITLE_IMPORT, C.SUBTITLE_EXPORT, C.AGENT_PICK_TRANSCRIPTION_BINARY, C.AGENT_PICK_TRANSCRIPTION_MODEL,
    C.AGENT_COPY_MCP_CLIENT_CONFIG, C.AGENT_RUN_ASSISTANT, C.AGENT_CANCEL_ASSISTANT, C.AGENT_TEST_ASSISTANT]) {
    expect(() => native.handlers.get(channel)!({ sender, senderFrame: null } as IpcMainInvokeEvent)).toThrow(/IPC/)
  }
  const file = path.join(dir, 'sound.wav')
  await fs.writeFile(file, 'test media identity')
  await expect(invoke(C.AGENT_TRANSCRIBE_MEDIA, file)).rejects.toThrow(/未授权/)
  await expect(invoke(C.AGENT_GET_TRANSCRIPT, file)).rejects.toThrow(/未授权/)
  await expect(invoke(C.AGENT_SEARCH_TRANSCRIPT, { query: 'one', clips: [fixtureClip(file)], subtitles: [] })).rejects.toThrow(/未授权/)
  authorizeMediaPath(file)
  expect(await invoke(C.AGENT_GET_TRANSCRIPT, file)).toBeNull()
  expect(await invoke(C.AGENT_SEARCH_TRANSCRIPT, { query: 'one', clips: [fixtureClip(file)],
    subtitles: [{ id: 's', startTime: 0, endTime: 1, text: 'One' }] })).toMatchObject([{ subtitleId: 's' }])
  expect(native.open).not.toHaveBeenCalled()
  expect(native.save).not.toHaveBeenCalled()
})

it('copies only available client configurations using the native clipboard', async () => {
  const configs = await invoke(C.AGENT_GET_MCP_CLIENT_CONFIGS) as Record<string, string>
  await invoke(C.AGENT_COPY_MCP_CLIENT_CONFIG, 'codex')
  expect(native.copy).toHaveBeenCalledWith(configs.codex)
  await expect(invoke(C.AGENT_COPY_MCP_CLIENT_CONFIG, 'streamableHttp')).rejects.toThrow(/unavailable/)
  await expect(invoke(C.AGENT_COPY_MCP_CLIENT_CONFIG, 'toString')).rejects.toThrow(/unavailable/)
  expect(native.copy).toHaveBeenCalledOnce()
})

it.each([
  [C.AGENT_PICK_TRANSCRIPTION_BINARY, 'whisper.exe', ['exe', 'cmd', 'bat']],
  [C.AGENT_PICK_TRANSCRIPTION_MODEL, 'model.bin', ['bin', 'gguf', 'pt']]
] as const)('returns the native picker selection or null for %s', async (channel, file, extensions) => {
  native.open.mockResolvedValueOnce({ canceled: false, filePaths: [file] }).mockResolvedValueOnce({ canceled: true, filePaths: [] })
  expect(await invoke(channel)).toBe(file)
  expect(native.open).toHaveBeenCalledWith(native.win, { properties: ['openFile'], filters: [
    { name: expect.any(String), extensions }, { name: expect.any(String), extensions: ['*'] }
  ] })
  expect(await invoke(channel)).toBeNull()
})

it('pushes server lifecycle, read-only, rotation, request counts and startup failures', async () => {
  const portBlocker = createServer()
  await new Promise<void>(resolve => portBlocker.listen(0, '127.0.0.1', resolve))
  const address = portBlocker.address()
  if (!address || typeof address === 'string') throw new Error('Expected a TCP address')
  function latest(): McpServerStatus {
    const pushes = native.win.webContents.send.mock.calls.filter(([channel]) => channel === C.AGENT_STATUS_CHANGED)
    return pushes[pushes.length - 1][1]
  }
  try {
    await expect(invoke(C.AGENT_UPDATE_SETTINGS, { mcpEnabled: true, mcpPort: address.port })).rejects.toThrow()
    expect(latest()).toMatchObject({ enabled: true, running: false, lastError: expect.stringContaining('EADDRINUSE') })
    await invoke(C.AGENT_UPDATE_SETTINGS, { mcpPort: 0 })
    const started = latest()
    expect(started).toMatchObject({ running: true, lastError: null, activeRequests: 0 })
    await invoke(C.AGENT_UPDATE_SETTINGS, { readOnlyMode: true })
    expect(latest().readOnlyMode).toBe(true)
    const rotated = await invoke(C.AGENT_ROTATE_MCP_TOKEN) as McpServerStatus
    expect(latest()).toEqual(rotated)
    expect(rotated.tokenPreview).not.toBe(started.tokenPreview)
    const { token } = JSON.parse(await fs.readFile(rotated.connectionFilePath!, 'utf8'))
    const response = await fetch(rotated.url!, { method: 'POST', headers: { Authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })
    expect(response.status).toBe(200)
    expect(native.win.webContents.send).toHaveBeenCalledWith(C.AGENT_STATUS_CHANGED, expect.objectContaining({ activeRequests: 1 }))
    expect(latest().activeRequests).toBe(0)
    expect(JSON.stringify(latest())).not.toContain(token)
  } finally {
    await invoke(C.AGENT_UPDATE_SETTINGS, { mcpEnabled: false, readOnlyMode: false })
    await new Promise<void>(resolve => portBlocker.close(() => resolve()))
  }
  expect(latest()).toMatchObject({ enabled: false, running: false, port: null })
})

it('imports UTF-8 text only from selected subtitle files and enforces the 10 MB limit', async () => {
  const file = path.join(dir, '字幕.vtt')
  const content = 'WEBVTT\n\n00:00.000 --> 00:01.000\n早上好'
  await fs.writeFile(file, content)
  native.open.mockResolvedValueOnce({ canceled: true, filePaths: [] }).mockResolvedValue({ canceled: false, filePaths: [file] })
  expect(await invoke(C.SUBTITLE_IMPORT)).toBeNull()
  expect(await invoke(C.SUBTITLE_IMPORT)).toEqual({ content, format: 'vtt' })
  await fs.truncate(file, 10 * 1024 * 1024 + 1)
  await expect(invoke(C.SUBTITLE_IMPORT)).rejects.toThrow(/10 MB/)
})

it('atomically replaces the chosen SRT and leaves a cancelled or incorrectly named destination alone', async () => {
  const file = path.join(dir, 'captions.srt')
  const content = '1\n00:00:00,000 --> 00:00:02,000\n字幕\n'
  await fs.writeFile(file, 'original')
  native.save.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ canceled: false, filePath: file + '.txt' })
    .mockResolvedValue({ canceled: false, filePath: file })
  expect(await invoke(C.SUBTITLE_EXPORT, 'captions', content)).toBeNull()
  await expect(invoke(C.SUBTITLE_EXPORT, 'captions', content)).rejects.toThrow(/\.srt/)
  expect(await fs.readFile(file, 'utf8')).toBe('original')
  expect(await invoke(C.SUBTITLE_EXPORT, 'captions', content)).toBe(file)
  expect(await fs.readFile(file, 'utf8')).toBe(content)
  expect((await fs.readdir(dir)).filter(name => name.endsWith('.tmp'))).toEqual([])
})
