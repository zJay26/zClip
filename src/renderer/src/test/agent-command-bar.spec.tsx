import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_AGENT_SETTINGS, type AssistantRunResult } from '@shared/agent-types'
import { getClipTimelineRange } from '@shared/timeline-utils'
import type { TimelineClip } from '@shared/types'
import AgentCommandBar from '../components/Agent/AgentCommandBar'
import AgentActivityDrawer from '../components/Agent/AgentActivityDrawer'
import AppLayout from '../components/Layout/AppLayout'
import { PreferencesProvider } from '../contexts/preferences'
import { useAgentBridge } from '../hooks/useAgentBridge'
import { runRecipe } from '../lib/agent-recipes'
import { executeAgentCommand } from '../stores/agent-commands'
import { useAgentUiStore } from '../stores/agent-ui-store'
import { useProjectStore } from '../stores/project-store'
import { registerProjectDraft } from '../stores/project-drafts'
import { createDefaultOperations, takeSnapshot } from '../stores/project-store-helpers'

const project = useProjectStore.getState
const agent = useAgentUiStore.getState
const file = 'D:/media/opening scene.mp4'
function seed(linked = false) {
  const clip: TimelineClip = { id: 'v', groupId: 'g', track: 'video', trackIndex: 0, filePath: file, startTime: 2, duration: 8,
    mediaInfo: { filePath: file, hasAudio: true, hasVideo: true, width: 320, height: 240, fps: 30, videoCodec: 'h264',
      audioCodec: 'aac', duration: 8, sampleRate: 48000, fileSize: 123 } }
  const clips = [clip]
  if (linked) clips.push({ ...clip, id: 'a', track: 'audio' })
  clips.push({ ...clip, id: 'next', groupId: 'next', startTime: 10 })
  project().restoreProjectData({ ...project().buildProjectData(), clips, currentTime: 3.25,
    operationsByClip: Object.fromEntries(clips.map(c => [c.id, createDefaultOperations(c.duration)])) })
  project().selectClip('v')
  project().setCurrentTime(3.25)
}
function ranges(track: 'video' | 'audio') {
  return project().clips.filter(c => c.track === track).map(c => {
    const r = getClipTimelineRange(c, project().operationsByClip)
    return [r.start, r.end, r.trimStart, r.trimEnd]
  })
}
function interval(timelineStart: number | null, timelineEnd: number | null) {
  return { timelineStart, timelineEnd, mediaStart: 0, mediaEnd: 0, duration: 0 }
}
const api = {
  analyzeSilence: vi.fn(), detectScenes: vi.fn(), analyzeLoudness: vi.fn(), transcribeMedia: vi.fn(), exportSubtitleFile: vi.fn(),
  runAssistantPrompt: vi.fn(), cancelAssistantPrompt: vi.fn(), testAssistantConnection: vi.fn(),
  onExportProgress: () => () => {}, onExportComplete: () => () => {}, onExportError: () => () => {},
  onAppCloseRequest: () => () => {}, getCacheStats: async () => null, getAutosave: async () => null, getRecentProjects: async () => []
}
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('api', api)
  window.localStorage.setItem('zclip.ui.preferences.v1', JSON.stringify({ language: 'en' }))
  useAgentUiStore.setState({ settings: structuredClone(DEFAULT_AGENT_SETTINGS) })
  seed()
})
afterEach(() => { cleanup(); agent().reset(); project().reset(); vi.unstubAllGlobals() })

describe('offline editing recipes', () => {
  it('exports a pending subtitle draft and rejects an invalid draft before starting analysis', async () => {
    const cue = project().addSubtitle({ text: 'before', startTime: 0, endTime: 1 })!
    const stop = registerProjectDraft(() => project().updateSubtitle(cue.id, { text: 'after' }))
    try {
      api.exportSubtitleFile.mockResolvedValue('D:/captions.srt')
      expect(await runRecipe('export-srt')).toMatchObject({ status: 'success' })
      expect(api.exportSubtitleFile).toHaveBeenCalledWith('subtitles.srt', expect.stringContaining('after'))
    } finally { stop() }
    const invalid = registerProjectDraft(() => false)
    try {
      expect(await runRecipe('remove-silences')).toMatchObject({ status: 'error' })
      expect(api.analyzeSilence).not.toHaveBeenCalled()
    } finally { invalid() }
  })

  it('rejects analysis after a new subtitle draft or a project switch begins', async () => {
    api.analyzeSilence.mockResolvedValue({ silences: [interval(5, 6)] })
    const task = runRecipe('remove-silences')
    const stop = registerProjectDraft(() => !!project().addSubtitle({ text: 'draft', startTime: 2, endTime: 3 }))
    try {
      expect(await task).toMatchObject({ status: 'error', mutated: false })
      expect(project().subtitles[0].text).toBe('draft')
      expect(project().clips).toHaveLength(2)
      expect(project().historyPast).toHaveLength(1)
    } finally { stop() }
    const switching = runRecipe('remove-silences')
    useProjectStore.setState({ loading: true, loadingProject: true })
    expect(await switching).toMatchObject({ status: 'error', mutated: false })
    expect(project().clips).toHaveLength(2)
    expect(await runRecipe('export-srt')).toMatchObject({ status: 'error' })
    expect(api.exportSubtitleFile).not.toHaveBeenCalled()
  })

  it('removes leading, internal and trailing silence, ripples linked clips and restores the exact timeline in one Undo', async () => {
    seed(true)
    const before = takeSnapshot(project())
    const historySize = project().historyPast.length
    const fetchSpy = vi.fn(() => { throw new Error('Unexpected network call') })
    vi.stubGlobal('fetch', fetchSpy)
    api.analyzeSilence.mockResolvedValue({ silences: [
      interval(9, 10), interval(5.5, 6.5), interval(2, 3), interval(5, 6), interval(null, null), interval(-1, 0)
    ] })
    const events: string[] = []
    const off = useAgentUiStore.subscribe(s => { if (s.lastActivity) events.push(s.lastActivity.type) })
    const result = await runRecipe('remove-silences')
    off()
    expect(result).toMatchObject({ status: 'success', source: 'recipe', mutated: true })
    expect(api.analyzeSilence).toHaveBeenCalledWith(file, { clip: expect.objectContaining({ id: 'v' }), noiseDb: -35, minDuration: 0.45, padding: 0.06 })
    expect(ranges('video')).toEqual([[2, 4, 1, 3], [4, 6.5, 4.5, 7], [6.5, 14.5, 0, 8]])
    expect(ranges('audio')).toEqual([[2, 4, 1, 3], [4, 6.5, 4.5, 7]])
    expect(events).toEqual(['start', 'complete'])
    expect(agent().entries).toHaveLength(1)
    expect(project().historyPast).toHaveLength(historySize + 1)
    project().undo()
    expect(takeSnapshot(project())).toEqual(before)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(api.runAssistantPrompt).not.toHaveBeenCalled()
  })

  it('keeps empty results out of history and rolls back previously split segments on a later failure', async () => {
    const before = takeSnapshot(project())
    api.analyzeSilence.mockResolvedValueOnce({ silences: [] }).mockResolvedValueOnce({ silences: [interval(4, 4.005), interval(7, 8)] })
    expect(await runRecipe('remove-silences')).toMatchObject({ mutated: false, status: 'success' })
    expect(await runRecipe('remove-silences')).toMatchObject({ mutated: false, status: 'error' })
    expect(takeSnapshot(project())).toEqual(before)
    expect(project().historyPast).toHaveLength(0)
  })

  it('splits once at each visible scene cut in one undo step', async () => {
    const before = takeSnapshot(project())
    api.detectScenes.mockResolvedValue({ scenes: [5, 8, null, 5, 10, 1].map(timelineTime => ({ timelineTime })) })
    expect(await runRecipe('split-scenes')).toMatchObject({ mutated: true })
    expect(api.detectScenes).toHaveBeenCalledWith(file, { clip: expect.objectContaining({ id: 'v' }), threshold: 0.3, minInterval: 0.6 })
    expect(ranges('video').map(r => r[0])).toEqual([2, 5, 8, 10])
    expect(project().historyPast).toHaveLength(1)
    project().undo()
    expect(takeSnapshot(project())).toEqual(before)
  })

  it('applies recommended volume and refuses stale analysis after an intervening edit', async () => {
    api.analyzeLoudness.mockResolvedValue({ recommendedVolumePercent: 165 })
    expect(await runRecipe('normalize-loudness')).toMatchObject({ mutated: true })
    expect(project().operationsByClip.v.find(op => op.type === 'volume')).toMatchObject({ enabled: true, params: { percent: 165 } })
    expect(api.analyzeLoudness).toHaveBeenCalledWith(file, { clip: expect.objectContaining({ id: 'v' }), targetLufs: -14 })
    const analysis = runRecipe('normalize-loudness')
    project().undo()
    expect(await analysis).toMatchObject({ status: 'error', mutated: false })
    expect(project().historyPast).toHaveLength(0)
  })

  it('appends mapped local subtitles as one edit, and exports SRT without adding history', async () => {
    project().addSubtitle({ startTime: 0, endTime: 1, text: 'First' })
    const before = takeSnapshot(project())
    api.transcribeMedia.mockResolvedValue({ segments: [{ start: 1.5, end: 2, text: 'Local speech' }, { start: 9, end: 10, text: 'Outside' }] })
    expect(await runRecipe('transcribe-subtitles')).toMatchObject({ status: 'success', mutated: true })
    expect(project().subtitles).toHaveLength(2)
    expect(project().subtitles[1]).toMatchObject({ clipId: 'v', text: 'Local speech', startTime: 3.5, endTime: 4 })
    api.exportSubtitleFile.mockResolvedValue('D:/out.srt')
    expect(await runRecipe('export-srt')).toMatchObject({ mutated: false, status: 'success' })
    expect(api.exportSubtitleFile).toHaveBeenCalledWith('subtitles.srt', expect.stringContaining('00:00:03,500 --> 00:00:04,000'))
    project().undo()
    expect(takeSnapshot(project())).toEqual(before)
  })
})

function mountBar(enabled = false) {
  const onSettings = vi.fn()
  useAgentUiStore.setState({ commandBarOpen: true, settings: { ...DEFAULT_AGENT_SETTINGS,
    assistant: { ...DEFAULT_AGENT_SETTINGS.assistant, enabled } } })
  function Editor() {
    useAgentBridge()
    return <AgentCommandBar onOpenAiSettings={onSettings} />
  }
  render(<PreferencesProvider><Editor /></PreferencesProvider>)
  return { onSettings, field: screen.getByRole('combobox'), dialog: screen.getByRole('dialog', { name: 'Command bar' }) }
}

describe('command bar', () => {
  it('opens from the activity drawer and focuses the command input', () => {
    useAgentUiStore.setState({ drawerOpen: true })
    render(<PreferencesProvider>
      <AgentActivityDrawer seekTo={vi.fn()} onOpenAiSettings={vi.fn()} />
      <AgentCommandBar onOpenAiSettings={vi.fn()} />
    </PreferencesProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Command bar' }))
    expect(agent()).toMatchObject({ drawerOpen: false, commandBarOpen: true })
    expect(screen.getByRole('combobox')).toHaveFocus()
  })
  it('focuses the input, filters and navigates recipes, then executes an offline recipe using Enter', async () => {
    const { field } = mountBar()
    expect(field).toHaveFocus()
    expect(screen.getAllByRole('option')).toHaveLength(6)
    expect(screen.getByRole('option', { name: /Export SRT/ })).toBeDisabled()
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Split clip')
    fireEvent.keyDown(field, { key: 'ArrowUp' })
    expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Remove silences')
    fireEvent.change(field, { target: { value: 'timeline gaps' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(project().clips[0].startTime).toBe(0))
    expect(project().toast?.action?.label).toBe('Undo recipe')
    act(() => project().toast?.action?.onSelect())
    expect(project().clips[0].startTime).toBe(2)
    expect(api.runAssistantPrompt).not.toHaveBeenCalled()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(agent().commandBarOpen).toBe(false)
  })

  it('inserts timeline anchors and links directly to AI settings when disabled', () => {
    const { field, onSettings } = mountBar()
    fireEvent.click(screen.getByRole('button', { name: /@playhead.*00:03.25/ }))
    fireEvent.click(screen.getByRole('button', { name: /@selected/ }))
    fireEvent.click(screen.getByRole('button', { name: /@clip:/ }))
    expect(field).toHaveValue('@playhead @selected @clip:"opening scene.mp4" ')
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    expect(api.runAssistantPrompt).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Settings → AI & MCP' }))
    expect(onSettings).toHaveBeenCalledOnce()
    expect(agent().commandBarOpen).toBe(false)
  })

  it('shows progress, sends a prompt with Ctrl+Enter, renders steps and undoes only that run', async () => {
    const before = takeSnapshot(project())
    const { field } = mountBar(true)
    let finish!: (reply: AssistantRunResult) => void
    api.runAssistantPrompt.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    fireEvent.change(field, { target: { value: 'Split @selected' } })
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })
    expect(api.runAssistantPrompt).toHaveBeenCalledWith({ prompt: 'Split @selected' })
    await waitFor(() => expect(screen.getByText('Assistant running…')).toBeVisible())
    await act(async () => {
      for (const time of [7, 4]) {
        const edit = await executeAgentCommand({ type: 'split_clip', clipId: 'v', time })
        agent().ingestActivity({ type: 'complete', entry: { id: String(time), timestamp: new Date().toISOString(),
          source: 'assistant', tool: 'split_clip', summary: edit.summary, mutated: edit.mutated, undoToken: edit.undoToken, status: 'success' } })
      }
      finish({ ok: true, reply: 'Both cuts applied.', mutated: true, steps: [
        { tool: 'split_clip', ok: true, summary: 'Cut at 7s', mutated: true }, { tool: 'split_clip', ok: true, summary: 'Cut at 4s', mutated: true }
      ] })
    })
    expect(screen.getByText('Both cuts applied.')).toBeVisible()
    expect(screen.getByText(/Cut at 4s/)).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(takeSnapshot(project())).toEqual(before)
    expect(project().historyPast).toHaveLength(0)
  })

  it('cancels an active assistant run', async () => {
    const { field } = mountBar(true)
    let finish!: (reply: AssistantRunResult) => void
    api.runAssistantPrompt.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    api.cancelAssistantPrompt.mockImplementation(async () => finish({ ok: false, reply: '', error: 'Cancelled', steps: [], mutated: false }))
    fireEvent.change(field, { target: { value: 'Review' } })
    fireEvent.click(screen.getByRole('button', { name: /Run with AI/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Cancelled')
    expect(api.cancelAssistantPrompt).toHaveBeenCalledOnce()
  })

  it('routes Ctrl+K through AppLayout, respecting text fields, open dialogs and the AI settings destination', async () => {
    project().reset()
    render(<PreferencesProvider><AppLayout /><input aria-label="Project name" /></PreferencesProvider>)
    const shortcut = { key: 'k', code: 'KeyK', ctrlKey: true }
    fireEvent.keyDown(screen.getByLabelText('Project name'), shortcut)
    expect(agent().commandBarOpen).toBe(false)
    fireEvent.keyDown(document.body, { key: 'F1', code: 'F1' })
    const help = screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
    await waitFor(() => expect(within(help).getByText('Ctrl+K')).toBeVisible())
    fireEvent.keyDown(help, shortcut)
    expect(agent().commandBarOpen).toBe(false)
    fireEvent.keyDown(help, { key: 'Escape' })
    await waitFor(() => expect(help).not.toBeInTheDocument())
    fireEvent.keyDown(document.body, shortcut)
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Command bar' })).toBeVisible())
    fireEvent.click(screen.getByRole('button', { name: 'Settings → AI & MCP' }))
    await waitFor(() => expect(screen.getByText('In-App AI Assistant (Optional)')).toBeVisible())
  })
})
