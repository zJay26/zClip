import React from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_SETTINGS, type AgentActionLogEntry, type AgentActivityEvent, type AgentSettingsUpdate, type McpServerStatus } from '@shared/agent-types'
import AgentActivityDrawer from '@renderer/components/Agent/AgentActivityDrawer'
import SettingsDialog from '@renderer/components/Layout/SettingsDialog'
import TopToolbar from '@renderer/components/Layout/TopToolbar'
import TimelineAgentCursor from '@renderer/components/Timeline/TimelineAgentCursor'
import Timeline from '@renderer/components/Timeline/Timeline'
import { Toast } from '@renderer/components/ui'
import { PreferencesProvider } from '@renderer/contexts/preferences'
import { useAgentBridge } from '@renderer/hooks/useAgentBridge'
import { useAgentUiStore } from '@renderer/stores/agent-ui-store'
import { useProjectStore } from '@renderer/stores/project-store'
import { executeAgentCommand } from '@renderer/stores/agent-commands'

const agent = useAgentUiStore.getState
const project = useProjectStore.getState
const stopped: McpServerStatus = { enabled: false, running: false, readOnlyMode: false, port: null, url: null,
  activeRequests: 0, tokenPreview: null, connectionFilePath: null, lastError: null }
const running: McpServerStatus = { ...stopped, enabled: true, running: true, port: 47921,
  url: 'http://127.0.0.1:47921/mcp', tokenPreview: '…abcdef' }

function activity(type: AgentActivityEvent['type'], id: string, fields: Partial<AgentActionLogEntry> = {}): AgentActivityEvent {
  return { type, entry: { id, timestamp: '2026-01-02T03:04:05Z', tool: 'split_clip', summary: 'Split opening shot', source: 'mcp',
    status: type === 'start' ? 'running' : type === 'error' ? 'error' : 'success', mutated: false, ...fields } }
}

beforeEach(() => {
  window.localStorage.clear()
  window.localStorage.setItem('zclip.ui.preferences.v1', JSON.stringify({ language: 'en' }))
})
afterEach(() => {
  cleanup()
  agent().reset()
  project().clearToast()
  project().reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('agent presence', () => {
  it('updates running entries in place and tracks overlapping actions through success and failure', () => {
    agent().ingestActivity(activity('start', 'first', { focusTime: 0 }))
    expect(agent()).toMatchObject({ activeAction: { id: 'first' }, agentCursorTime: 0, agentCursorLabel: 'split_clip' })
    agent().ingestActivity(activity('start', 'second', { tool: 'move_clip' }))
    agent().ingestActivity(activity('error', 'second', { error: 'Move failed' }))
    expect(agent().activeAction?.id).toBe('first')
    agent().ingestActivity(activity('start', 'third'))
    agent().ingestActivity(activity('complete', 'first', { focusTime: 12 }))
    expect(agent().activeAction?.id).toBe('third')
    expect(agent().entries.map(({ id, status }) => [id, status])).toEqual([['third', 'running'], ['second', 'error'], ['first', 'success']])
    agent().ingestActivity(activity('error', 'third', { focusTime: NaN }))
    expect(agent().activeAction).toBeNull()
    expect(agent().agentCursorTime).toBe(12)
  })

  it('keeps the newest 100 entries and replaces duplicates', () => {
    for (let i = 0; i <= 100; i++) agent().ingestActivity(activity('start', String(i)))
    agent().ingestActivity(activity('complete', '50'))
    expect(agent().entries).toHaveLength(100)
    expect(agent().entries.map(e => e.id)).toEqual(Array.from({ length: 100 }, (_, i) => String(100 - i)))
    expect(agent().entries[50].status).toBe('success')
    agent().clearEntries()
    expect(agent().entries).toHaveLength(0)
    agent().ingestActivity(activity('complete', '100'))
    expect(agent().activeAction?.id).toBe('99')
  })

  it('renews cursor and block timers, and cancels both on clear or reset', () => {
    vi.useFakeTimers()
    const finish = () => agent().ingestActivity(activity('complete', 'edit', { focusTime: 2, affectedClipIds: ['v'], affectedSubtitleIds: ['s'] }))
    finish()
    vi.advanceTimersByTime(3000)
    finish()
    vi.advanceTimersByTime(3499)
    expect(agent()).toMatchObject({ agentCursorTime: 2, highlightedClipIds: ['v'], highlightedSubtitleIds: ['s'] })
    vi.advanceTimersByTime(1)
    expect(agent()).toMatchObject({ highlightedClipIds: [], highlightedSubtitleIds: [] })
    vi.advanceTimersByTime(499)
    expect(agent().agentCursorTime).toBe(2)
    vi.advanceTimersByTime(1)
    expect(agent()).toMatchObject({ agentCursorTime: null, agentCursorLabel: null })
    expect(vi.getTimerCount()).toBe(0)
    finish()
    agent().clearHighlights()
    expect(vi.getTimerCount()).toBe(0)
    expect(agent().entries).toHaveLength(1)
    finish()
    agent().reset()
    expect(vi.getTimerCount()).toBe(0)
    expect(agent()).toMatchObject({ settings: null, mcpStatus: null, entries: [], drawerOpen: false, commandBarOpen: false })
  })

  it('places the non-interactive AI badge at timeline coordinates only while focused', () => {
    const { container } = render(<TimelineAgentCursor timeToX={time => time * 20} />)
    expect(container).toBeEmptyDOMElement()
    act(() => agent().ingestActivity(activity('complete', 'edit', { focusTime: 3 })))
    expect(screen.getByText('AI')).toBeVisible()
    expect(screen.getByText('split_clip')).toBeVisible()
    expect(container.firstChild).toHaveStyle({ left: '60px' })
    expect(container.firstChild).toHaveClass('pointer-events-none', 'w-[1.5px]')
    act(() => agent().clearHighlights())
    expect(container).toBeEmptyDOMElement()
  })

  it('highlights just the affected video, audio and subtitle blocks in the scroll layer', () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const mediaInfo = { filePath: 'shot.mp4', duration: 3, width: 320, height: 240, fps: 30, videoCodec: 'h264',
      audioCodec: 'aac', hasVideo: true, hasAudio: true, sampleRate: 48000, fileSize: 1 }
    const clip = { id: 'video', groupId: 'g', track: 'video' as const, trackIndex: 0, filePath: mediaInfo.filePath, startTime: 0, duration: 3, mediaInfo }
    useProjectStore.setState({ clips: [clip, { ...clip, id: 'audio', track: 'audio' }], timelineDuration: 3 })
    project().addSubtitle({ id: 'sub', startTime: 0, endTime: 2, text: 'Caption' })
    const { container } = render(<Timeline seekTo={vi.fn()} />)
    const blocks = [...Array.from(container.querySelectorAll('.timeline-clip')), screen.getByRole('button', { name: 'Caption' })]
    expect(blocks).toHaveLength(3)
    act(() => agent().ingestActivity(activity('complete', 'edit', { affectedClipIds: ['video', 'audio'], affectedSubtitleIds: ['sub'] })))
    blocks.forEach(block => expect(block).toHaveClass('ring-2', 'ring-accent/80'))
    act(() => agent().ingestActivity(activity('complete', 'edit2', { affectedSubtitleIds: ['sub'] })))
    expect(blocks[0]).not.toHaveClass('ring-accent/80')
    expect(blocks[1]).not.toHaveClass('ring-accent/80')
    expect(blocks[2]).toHaveClass('ring-accent/80')
  })
})

function mockApi() {
  let settings = structuredClone(DEFAULT_AGENT_SETTINGS)
  let status = { ...stopped }
  let onActivity: ((event: AgentActivityEvent) => void) | undefined
  let onStatus: ((status: McpServerStatus) => void) | undefined
  function push(next: McpServerStatus) { status = next; onStatus?.(status) }
  const api = {
    getSettings: vi.fn(async () => settings), getMcpStatus: vi.fn(async () => status),
    onMcpStatusChanged: vi.fn((cb: typeof onStatus) => { onStatus = cb; return () => { onStatus = undefined } }),
    onAgentActivity: vi.fn((cb: typeof onActivity) => { onActivity = cb; return () => { onActivity = undefined } }),
    updateSettings: vi.fn(async (patch: AgentSettingsUpdate) => {
      settings = { ...settings, ...patch, transcription: { ...settings.transcription, ...patch.transcription },
        assistant: { ...settings.assistant, ...patch.assistant } }
      push({ ...(settings.mcpEnabled ? running : stopped), readOnlyMode: settings.readOnlyMode })
      return settings
    }),
    rotateMcpToken: vi.fn(async () => { push({ ...status, tokenPreview: '…123456' }); return status }),
    addAllowedDirectory: vi.fn(async () => (settings = { ...settings, allowedDirectories: ['D:/Media'] })),
    removeAllowedDirectory: vi.fn(async (dir: string) => (settings = { ...settings, allowedDirectories: settings.allowedDirectories.filter(path => dir !== path) })),
    getMcpClientConfigs: vi.fn(async () => ({ claudeCode: 'Claude Code config', codex: 'Codex config', cursor: 'Cursor config',
      claudeDesktop: 'Desktop config', streamableHttp: status.running ? 'HTTP config ' + status.tokenPreview : '' })),
    copyMcpClientConfig: vi.fn().mockResolvedValue(undefined),
    testAssistantConnection: vi.fn(async () => ({ ok: true, message: 'Connected', latencyMs: 15 })),
    pickTranscriptionBinary: vi.fn(async () => 'D:/Whisper/whisper.exe'), pickTranscriptionModel: vi.fn(async () => 'D:/Whisper/model.bin'),
    detectTranscriptionEngines: vi.fn(async () => ({ ready: true, activeEngine: 'whisper-cpp',
      engines: [{ kind: 'whisper-cpp', available: true, detail: 'D:/Whisper' }, { kind: 'local-http', available: false, detail: '' }] })),
    setAssistantApiKey: vi.fn(async (_key: string) => (settings = { ...settings, assistant: { ...settings.assistant, hasApiKey: true } })),
    clearAssistantApiKey: vi.fn(async () => (settings = { ...settings, assistant: { ...settings.assistant, hasApiKey: false } }))
  }
  vi.stubGlobal('api', api)
  return { api, push, emit: (event: AgentActivityEvent) => onActivity?.(event) }
}

const noop = () => {}
const toolbarProps = { loading: false, sourceFile: null, clips: [], projectFilePath: null, projectDirty: false, recentProjects: [],
  canUndo: false, canRedo: false, onUndo: noop, onRedo: noop, onOpenFiles: noop, onNewProject: noop, onOpenProject: noop,
  onSaveProject: noop, onSaveProjectAs: noop, onOpenRecentProject: noop, onOpenExport: noop, onOpenSettings: noop,
  updateAvailable: false, missingMediaCount: 0, onRelinkMissingMedia: noop }

it('keeps a fresh toolbar clean and exposes read-only, seek, undo, clear and settings from the activity pill', async () => {
  const { api, push, emit } = mockApi()
  renderHook(useAgentBridge)
  const openSettings = vi.fn()
  render(<PreferencesProvider><TopToolbar {...toolbarProps} />
    <AgentActivityDrawer seekTo={project().setCurrentTime} onOpenAiSettings={openSettings} /></PreferencesProvider>)
  await waitFor(() => expect(agent().mcpStatus).toEqual(stopped))
  expect(screen.queryByTitle('View AI activity')).toBeNull()
  await act(async () => { await api.updateSettings({ mcpEnabled: true }) })
  fireEvent.click(screen.getByRole('button', { name: 'MCP' }))
  const drawer = within(screen.getByRole('dialog', { name: 'AI activity' }))
  await waitFor(() => expect(drawer.getByText('127.0.0.1:47921')).toBeVisible())
  expect(drawer.getByText('No AI activity yet')).toBeVisible()
  fireEvent.click(drawer.getByRole('switch', { name: 'Read-only' }))
  await waitFor(() => expect(drawer.getByRole('switch')).toBeChecked())
  expect(api.updateSettings).toHaveBeenCalledWith({ readOnlyMode: true })
  expect(screen.getByRole('button', { name: 'MCP RO' })).toBeVisible()
  act(() => {
    project().addSubtitle({ text: 'Undo me', startTime: 0, endTime: 8 })
    emit(activity('start', 'first'))
  })
  expect(screen.getByRole('button', { name: 'AI · split_clip' })).toBeVisible()
  act(() => emit(activity('complete', 'first', { focusTime: 4, durationMs: 31 })))
  fireEvent.click(drawer.getByText('Split opening shot'))
  expect(project().currentTime).toBe(4)
  expect(drawer.getByText('31 ms')).toBeVisible()
  fireEvent.click(drawer.getByRole('button', { name: 'Undo last' }))
  expect(project().subtitles).toHaveLength(0)
  act(() => push({ ...running, running: false, lastError: 'Port busy' }))
  expect(screen.getByRole('button', { name: 'MCP!' })).toBeVisible()
  expect(drawer.getByRole('alert')).toHaveTextContent('Port busy')
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(agent().drawerOpen).toBe(false)
  act(() => push(stopped))
  fireEvent.click(screen.getByRole('button', { name: 'AI activity' }))
  fireEvent.click(drawer.getByRole('button', { name: 'Clear' }))
  expect(agent().entries).toEqual([])
  expect(screen.queryByTitle('View AI activity')).toBeNull()
  fireEvent.click(drawer.getByRole('button', { name: 'AI Settings' }))
  expect(openSettings).toHaveBeenCalledOnce()
  expect(agent().drawerOpen).toBe(false)
})

async function renderSettings() {
  const mock = mockApi()
  renderHook(useAgentBridge)
  render(<PreferencesProvider><SettingsDialog open page="ai" onPageChange={noop} onClose={noop} cacheLabel=""
    onClearCache={noop} updateAvailable={false} onOpenUpdates={noop} /></PreferencesProvider>)
  await screen.findByText('Claude Code config')
  return mock.api
}

it('edits MCP settings, copies client-specific configurations and refreshes HTTP credentials after rotation', async () => {
  const api = await renderSettings()
  const enable = screen.getByRole('switch', { name: 'Enable MCP server' })
  expect(enable).not.toBeChecked()
  fireEvent.click(enable)
  await waitFor(() => expect(enable).toBeChecked())
  expect(api.updateSettings).toHaveBeenCalledWith({ mcpEnabled: true })
  const readOnly = screen.getByRole('switch', { name: 'Read-only' })
  fireEvent.click(readOnly)
  await waitFor(() => expect(readOnly).toBeChecked())
  expect(api.updateSettings).toHaveBeenCalledWith({ readOnlyMode: true })
  const port = screen.getByLabelText(/Port \(/)
  const applyPort = screen.getByRole('button', { name: 'Apply port' })
  for (const invalid of ['1023', '65536', '1.5', '']) {
    fireEvent.change(port, { target: { value: invalid } })
    expect(applyPort).toBeDisabled()
  }
  fireEvent.change(port, { target: { value: '0' } })
  fireEvent.click(applyPort)
  await waitFor(() => expect(agent().settings?.mcpPort).toBe(0))
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
  expect(screen.getByText('Codex config')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
  expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible()
  expect(api.copyMcpClientConfig).toHaveBeenCalledWith('codex')
  fireEvent.click(screen.getByRole('button', { name: 'HTTP' }))
  expect(screen.getByText('HTTP config …abcdef')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Rotate token' }))
  expect(await screen.findByText('HTTP config …123456')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Add folder…' }))
  expect(await screen.findByText('D:/Media')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Remove D:/Media' }))
  await waitFor(() => expect(screen.queryByText('D:/Media')).toBeNull())
  expect(api.removeAllowedDirectory).toHaveBeenCalledWith('D:/Media')
})

it('chooses ASR files with native pickers and detects engines with the saved configuration', async () => {
  const api = await renderSettings()
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'whisper-cpp' } })
  await waitFor(() => expect(agent().settings?.transcription.engine).toBe('whisper-cpp'))
  for (const label of ['Whisper.cpp binary', 'Model file', 'Whisper CLI binary']) {
    fireEvent.click(screen.getByRole('button', { name: 'Browse ' + label }))
    await waitFor(() => expect(screen.getByLabelText(label)).toHaveValue(label === 'Model file' ? 'D:/Whisper/model.bin' : 'D:/Whisper/whisper.exe'))
  }
  expect(api.pickTranscriptionBinary).toHaveBeenCalledTimes(2)
  expect(api.pickTranscriptionModel).toHaveBeenCalledOnce()
  fireEvent.change(screen.getByLabelText('Local HTTP URL'), { target: { value: 'http://localhost:8080' } })
  fireEvent.change(screen.getByLabelText('Default language'), { target: { value: 'zh' } })
  fireEvent.click(screen.getByRole('button', { name: 'Detect' }))
  expect(await screen.findByText('whisper-cpp · Available')).toBeVisible()
  expect(screen.getByText('local-http · Unavailable')).toBeVisible()
  expect(api.detectTranscriptionEngines).toHaveBeenCalledOnce()
  expect(agent().settings?.transcription).toEqual({ engine: 'whisper-cpp', whisperCppPath: 'D:/Whisper/whisper.exe',
    whisperCliPath: 'D:/Whisper/whisper.exe', modelPath: 'D:/Whisper/model.bin', localHttpUrl: 'http://localhost:8080', language: 'zh' })
})

it('saves assistant preferences and keeps only the encrypted-key flag after submission', async () => {
  const api = await renderSettings()
  fireEvent.click(screen.getByRole('switch', { name: 'Enable in-app AI assistant' }))
  await waitFor(() => expect(agent().settings?.assistant.enabled).toBe(true))
  fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://localhost:11434/v1' } })
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'test-model' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save assistant settings' }))
  await waitFor(() => expect(agent().settings?.assistant.model).toBe('test-model'))
  fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
  expect(await screen.findByText('Connected · 15 ms')).toBeVisible()
  expect(api.testAssistantConnection).toHaveBeenCalledOnce()
  const key = screen.getByLabelText('API Key')
  const secret = 'test-credential-value'
  expect(key).toHaveAttribute('type', 'password')
  fireEvent.change(key, { target: { value: secret } })
  expect(document.body.innerHTML).not.toContain(secret)
  fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
  expect(key).toHaveValue('')
  expect(await screen.findByText('Stored encrypted')).toBeVisible()
  expect(api.setAssistantApiKey).toHaveBeenCalledWith(secret)
  expect(JSON.stringify(agent())).not.toContain(secret)
  expect(document.body.innerHTML).not.toContain(secret)
  fireEvent.click(screen.getByRole('button', { name: 'Clear key' }))
  await waitFor(() => expect(screen.queryByText('Stored encrypted')).toBeNull())
  expect(api.clearAssistantApiKey).toHaveBeenCalledOnce()
  expect(agent().settings?.assistant.hasApiKey).toBe(false)
})

it.each(['mcp', 'assistant', 'recipe'] as const)('offers safe one-click undo for a completed %s edit and expires it after another edit', async source => {
  const { emit } = mockApi()
  const bridge = renderHook(useAgentBridge)
  function Notice() {
    const toast = useProjectStore(s => s.toast)
    return toast && <Toast action={toast.action}>{toast.message}</Toast>
  }
  render(<PreferencesProvider><Notice /></PreferencesProvider>)
  await waitFor(() => expect(agent().settings).not.toBeNull())
  act(() => emit(activity('complete', 'empty', { mutated: true })))
  expect(project().toast).toBeNull()
  const edit = await executeAgentCommand({ type: 'add_subtitle', text: 'First', startTime: 0, endTime: 1 })
  act(() => {
    emit(activity('start', 'edit', { mutated: true }))
    emit(activity('complete', 'read'))
    emit(activity('complete', 'recipe', { source: 'recipe', mutated: true }))
    emit(activity('error', 'failed', { mutated: true }))
  })
  expect(project().toast).toBeNull()
  act(() => emit(activity('complete', 'edit', { source, mutated: true, undoToken: edit.undoToken })))
  const label = source === 'recipe' ? 'Undo recipe' : 'Undo AI edit'
  fireEvent.click(screen.getByRole('button', { name: label }))
  expect(project().subtitles).toHaveLength(0)
  expect(screen.queryByRole('button', { name: label })).toBeNull()
  const next = await executeAgentCommand({ type: 'add_subtitle', text: 'Next', startTime: 0, endTime: 1 })
  act(() => {
    emit(activity('complete', 'next', { source, mutated: true, undoToken: next.undoToken }))
    project().addSubtitle({ text: 'Human edit', startTime: 2, endTime: 3 })
    emit(activity('complete', 'delayed', { source, mutated: true, undoToken: next.undoToken }))
  })
  expect(project().toast).toBeNull()
  bridge.unmount()
  act(() => emit(activity('start', 'after-unmount')))
  expect(agent().entries).toEqual([])
})

it('tolerates a partial preload and keeps a live status newer than its initial IPC snapshot', async () => {
  vi.stubGlobal('api', {})
  renderHook(useAgentBridge).unmount()
  const { api, push } = mockApi()
  let resolve!: (status: McpServerStatus) => void
  api.getMcpStatus.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  renderHook(useAgentBridge)
  await act(async () => { push(running); resolve(stopped) })
  expect(agent().mcpStatus).toEqual(running)
  expect(agent().settings?.mcpEnabled).toBe(true)
})
