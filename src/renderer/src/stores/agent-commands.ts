import type { AgentClipSummary, AgentCommandResult, AgentProjectStateSummary, EditorCommand } from '@shared/agent-types'
import { isProjectSettings } from '@shared/project-validation'
import { getClipTimelineRange } from '@shared/timeline-utils'
import { parseSrt, searchSubtitleCues, serializeSrt } from '@shared/subtitle-utils'
import type { TimelineClip } from '@shared/types'
import { createProjectStore, useProjectStore } from './project-store'
import { commitProjectDrafts } from './project-drafts'
import { cutRanges, inspectTimeline } from './agent-timeline'
import type { ProjectSnapshot, ProjectStore } from './project-store-types'

const state = useProjectStore.getState
const withinTransaction = { recordHistory: false }
// Keep ownership on the actual undo snapshot, including when the history limit is reached.
const undoTokens = new WeakMap<ProjectSnapshot, string>()
export function agentUndoToken(snapshot: ProjectSnapshot | undefined) {
  return snapshot && undoTokens.get(snapshot)
}
function markUndoable(result: AgentCommandResult) {
  const history = state().historyPast
  const snapshot = history[history.length - 1]
  if (!snapshot) return result
  const undoToken = crypto.randomUUID()
  undoTokens.set(snapshot, undoToken)
  return { ...result, undoToken, canUndo: true }
}

export function summarizeClip(clip: TimelineClip, project: ProjectStore): AgentClipSummary {
  const range = getClipTimelineRange(clip, project.operationsByClip)
  const { id, groupId, filePath, track, trackIndex, startTime } = clip
  const { hasVideo, hasAudio, width, height, fps } = clip.mediaInfo
  return {
    id, groupId, filePath, fileName: filePath.split(/[\\/]/).pop() || filePath, track, trackIndex, startTime,
    ...(clip.mediaInfo.isImage && { isImage: true }),
    timelineEnd: range.end, visibleDuration: range.visibleDuration, mediaDuration: clip.duration,
    trimStart: range.trimStart, trimEnd: range.trimEnd, speedRate: range.speedRate,
    linked: project.linkedGroups[groupId] !== false,
    embeddedAudioEnabled: track === 'video' && hasAudio && clip.embeddedAudioEnabled !== false,
    hasVideo, hasAudio, width, height, fps,
    operationsSummary: (project.operationsByClip[id] || []).map(({ type, enabled, params }) => ({
      type, enabled, params: { ...params }
    }))
  }
}

export function buildAgentProjectStateSummary(project: ProjectStore): AgentProjectStateSummary {
  const { projectFilePath, projectDirty, currentTime, timelineDuration, videoTrackCount, audioTrackCount } = project
  return {
    projectFilePath, projectDirty, currentTime, timelineDuration, videoTrackCount, audioTrackCount,
    documentId: project.documentId, documentRevision: project.documentRevision,
    projectSettings: structuredClone(project.projectSettings), selectedClipIds: [...project.selectedClipIds],
    selectedTransitionId: project.selectedTransitionId,
    selectedSubtitleId: project.selectedSubtitleId, subtitles: structuredClone(project.subtitles),
    subtitleStyle: { ...project.subtitleStyle },
    canUndo: project.historyPast.length > 0, canRedo: project.historyFuture.length > 0,
    historyPastCount: project.historyPast.length, historyFutureCount: project.historyFuture.length,
    clips: project.clips.map((clip) => summarizeClip(clip, project)),
    transitions: structuredClone(project.transitions), audioFades: structuredClone(project.audioFades)
  }
}

type Details = Pick<AgentCommandResult, 'summary' | 'data' | 'focusTime'>
type Query = Extract<EditorCommand, { type: 'inspect_timeline' | 'get_project_state' | 'get_playhead' | 'list_clips' | 'get_export_snapshot' | 'list_subtitles' | 'export_srt' }>
type TimelineCommand = Exclude<EditorCommand, { type: 'batch_edit' | 'import_media' | 'save_project' }>

function isQuery(command: EditorCommand): command is Query {
  return command.type === 'inspect_timeline' || command.type === 'get_project_state' || command.type === 'get_playhead' || command.type === 'list_clips' ||
    command.type === 'get_export_snapshot' || command.type === 'list_subtitles' || command.type === 'export_srt'
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function query(command: Query, project = state()): Details {
  switch (command.type) {
    case 'inspect_timeline':
      return { summary: 'Read timeline window', data: inspectTimeline(project, command) }
    case 'list_subtitles': {
      check(command.query === undefined || typeof command.query === 'string', 'Invalid subtitle query')
      const cues = searchSubtitleCues(project.subtitles, command.query ?? '')
      return { summary: `Listed ${cues.length} subtitles`, data: structuredClone(cues) }
    }
    case 'export_srt':
      return { summary: 'Exported SRT', data: serializeSrt(project.subtitles) }
    case 'get_export_snapshot':
      return { summary: 'Read export timeline', data: command.previewCommands ?
        simulate(command.previewCommands).project : project.buildProjectData() }
    case 'get_project_state':
      return { summary: 'Read project state', data: buildAgentProjectStateSummary(project) }
    case 'get_playhead':
      return { summary: 'Read playhead', data: { currentTime: project.currentTime, timelineDuration: project.timelineDuration } }
    case 'list_clips': {
      check(command.track === undefined || command.track === 'video' || command.track === 'audio', 'Invalid track')
      const clips = project.clips.filter((clip) => !command.track || clip.track === command.track)
      return { summary: `Listed ${clips.length} clips`, data: clips.map((clip) => summarizeClip(clip, project)) }
    }
  }
}

function success(details: Details, mutated = false, affectedClipIds: string[] = [], affectedSubtitleIds: string[] = []): AgentCommandResult {
  return { ...details, ok: true, mutated, affectedClipIds, affectedSubtitleIds, canUndo: state().historyPast.length > 0 }
}

function failure(error: string): AgentCommandResult {
  return { ...success({ summary: error }), ok: false, error }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function equal(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

// Include collateral edits (ripple moves, removed transitions and normalized neighbors).
// History restoration deep-clones records, so reference equality alone is insufficient.
function changedClipIds(before: ProjectStore, after: ProjectStore): Set<string> {
  const ids = new Set<string>()
  if (before.clips !== after.clips || before.operationsByClip !== after.operationsByClip ||
      before.linkedGroups !== after.linkedGroups) {
    const old = new Map(before.clips.map((clip) => [clip.id, clip]))
    for (const clip of after.clips) {
      if (!equal(old.get(clip.id), clip) || !equal(before.operationsByClip[clip.id], after.operationsByClip[clip.id]) ||
          before.linkedGroups[clip.groupId] !== after.linkedGroups[clip.groupId]) ids.add(clip.id)
      old.delete(clip.id)
    }
    old.forEach((clip) => ids.add(clip.id))
  }
  function compareEffects<T extends { id: string }>(previous: T[], next: T[], owners: (effect: T) => string[]) {
    if (previous === next) return
    const old = new Map(previous.map((effect) => [effect.id, effect]))
    for (const effect of next) {
      const prior = old.get(effect.id)
      if (!equal(prior, effect)) {
        if (prior) owners(prior).forEach((id) => ids.add(id))
        owners(effect).forEach((id) => ids.add(id))
      }
      old.delete(effect.id)
    }
    old.forEach((effect) => owners(effect).forEach((id) => ids.add(id)))
  }
  compareEffects(before.transitions, after.transitions, (effect) => [effect.leftClipId, effect.rightClipId])
  compareEffects(before.audioFades, after.audioFades, (effect) => [effect.clipId])
  return ids
}

function changedSubtitleIds(before: ProjectStore, after: ProjectStore): string[] {
  const ids = new Set<string>()
  const styleChanged = !equal(before.subtitleStyle, after.subtitleStyle)
  if (styleChanged || before.subtitles !== after.subtitles) {
    const previous = new Map(before.subtitles.map(cue => [cue.id, cue]))
    for (const cue of after.subtitles) {
      if (styleChanged || !equal(previous.get(cue.id), cue)) ids.add(cue.id)
      previous.delete(cue.id)
    }
    previous.forEach(cue => ids.add(cue.id))
  }
  if (before.selectedSubtitleId !== after.selectedSubtitleId) {
    if (before.selectedSubtitleId) ids.add(before.selectedSubtitleId)
    if (after.selectedSubtitleId) ids.add(after.selectedSubtitleId)
  }
  return Array.from(ids)
}

function clipById(project: ProjectStore, id: string): TimelineClip {
  const clip = project.clips.find((item) => item.id === id)
  check(clip, `Unknown clip: ${id}`)
  return clip
}

function requireClips(project: ProjectStore, ids: string[]): TimelineClip[] {
  check(Array.isArray(ids) && ids.length > 0, 'Expected a non-empty array of clip IDs')
  return Array.from(new Set(ids), (id) => clipById(project, id))
}

function edit(command: Exclude<TimelineCommand, Query>, project: ProjectStore, state = useProjectStore.getState): Details {
  switch (command.type) {
    case 'cut_ranges': return cutRanges(state, command)
    case 'add_subtitle': {
      const { type: _type, ...input } = command
      const cue = project.addSubtitle(input, withinTransaction)
      check(cue, 'Invalid subtitle or cue limit exceeded')
      return { summary: 'Added subtitle', data: cue, focusTime: cue.startTime }
    }
    case 'update_subtitle': {
      const { type: _type, subtitleId, ...patch } = command
      check(project.updateSubtitle(subtitleId, patch, withinTransaction), 'Invalid subtitle ID or patch')
      return { summary: 'Updated subtitle' }
    }
    case 'delete_subtitles': {
      check(Array.isArray(command.subtitleIds) && command.subtitleIds.length, 'Expected subtitle IDs')
      const known = new Set(project.subtitles.map(cue => cue.id))
      check(command.subtitleIds.every(id => known.has(id)), 'Unknown subtitle ID')
      const deleted = project.deleteSubtitles(command.subtitleIds, withinTransaction)
      return { summary: `Deleted ${deleted.length} subtitles`, data: deleted }
    }
    case 'replace_subtitles': {
      check(Array.isArray(command.cues), 'Expected subtitle cues')
      const inputs = command.append ? [...project.subtitles, ...command.cues] : command.cues
      const cues = project.replaceSubtitles(inputs, withinTransaction)
      check(cues.length === inputs.length, 'Invalid subtitle list')
      return { summary: command.append ? `Added ${command.cues.length} subtitles` : `Replaced subtitles with ${cues.length} cues`, data: cues }
    }
    case 'set_subtitle_style':
      check(project.setSubtitleStyle(command.style, withinTransaction), 'Invalid subtitle style')
      return { summary: 'Updated subtitle style' }
    case 'import_srt': {
      check(typeof command.content === 'string' && (command.replace === undefined || typeof command.replace === 'boolean') &&
        (command.offsetSeconds === undefined || Number.isFinite(command.offsetSeconds)), 'Invalid SRT import options')
      const offset = command.offsetSeconds ?? 0
      const parsed = parseSrt(command.content)
      check(parsed.length, 'No valid subtitles in SRT')
      const imported = parsed.map(cue => ({ ...cue, startTime: cue.startTime + offset, endTime: cue.endTime + offset }))
      const inputs = command.replace ? imported : [...project.subtitles, ...imported]
      check(project.replaceSubtitles(inputs, withinTransaction).length === inputs.length, 'Invalid subtitle times, text or cue count')
      return { summary: `Imported ${parsed.length} subtitles`, data: { importedCount: parsed.length } }
    }
    case 'seek':
      check(Number.isFinite(command.time), 'Invalid playhead time')
      project.setCurrentTime(command.time)
      return { summary: `Moved playhead to ${state().currentTime}s`, focusTime: state().currentTime }
    case 'select_clips': {
      const clips = requireClips(project, command.clipIds)
      check(command.mode === undefined || command.mode === 'add' || command.mode === 'replace', 'Invalid selection mode')
      clips.forEach((clip, index) => project.selectClip(clip.id, command.mode === 'add' || index > 0 ? 'add' : 'single'))
      return { summary: `Selected ${state().selectedClipIds.length} clips`, focusTime: clips[0].startTime }
    }
    case 'select_all':
      project.selectAllClips()
      return { summary: `Selected all ${project.clips.length} clips` }
    case 'clear_selection':
      project.clearSelection()
      return { summary: 'Cleared selection' }
    case 'split_clip': {
      const result = project.splitClipAtTime(command.time, command.clipId, withinTransaction)
      check(result.ok, result.error ?? 'Cannot split clips')
      return { summary: `Split ${result.createdClipIds.length} clips at ${command.time}s`, data: result, focusTime: command.time }
    }
    case 'trim_clip': {
      const clip = clipById(project, command.clipId)
      if (command.edge !== undefined || command.deltaSeconds !== undefined) {
        check((command.edge === 'start' || command.edge === 'end') && command.deltaSeconds !== undefined &&
          Number.isFinite(command.deltaSeconds) && command.trimStart === undefined && command.trimEnd === undefined,
        'Specify an edge and a finite deltaSeconds, or absolute trim times')
        project.trimClipEdge(clip.id, command.edge, command.deltaSeconds, withinTransaction)
      } else {
        const params = {
          ...(command.trimStart !== undefined && { startTime: command.trimStart }),
          ...(command.trimEnd !== undefined && { endTime: command.trimEnd })
        }
        check(project.setClipTrimById(clip.id, params, withinTransaction), 'Invalid trim range')
      }
      const range = getClipTimelineRange(clipById(state(), clip.id), state().operationsByClip)
      return { summary: `Trimmed clip ${clip.id}`, focusTime: command.edge === 'end' ? range.end : range.start }
    }
    case 'move_clip': {
      const clip = clipById(project, command.clipId)
      check(Number.isFinite(command.startTime) && command.startTime >= 0 && command.startTime <= 365 * 86400, 'Invalid startTime')
      const count = clip.track === 'video' ? project.videoTrackCount : project.audioTrackCount
      check(command.trackIndex === undefined || (Number.isInteger(command.trackIndex) &&
        command.trackIndex >= 0 && command.trackIndex < count), 'Invalid trackIndex')
      project.moveClip(clip.id, { startTime: command.startTime, trackIndex: command.trackIndex },
        { ...withinTransaction, moveSelection: false })
      return { summary: `Moved clip ${clip.id}`, focusTime: clipById(state(), clip.id).startTime }
    }
    case 'delete_clips': {
      const clips = requireClips(project, command.clipIds)
      check(command.closeGap === undefined || typeof command.closeGap === 'boolean', 'Invalid closeGap')
      const deletedClipIds = project.deleteClipsByIds(command.clipIds, { ...withinTransaction, closeGap: command.closeGap })
      const focusTime = Math.min(state().timelineDuration, ...clips.map((clip) => clip.startTime))
      return { summary: `Deleted ${deletedClipIds.length} clips`, data: { deletedClipIds }, focusTime }
    }
    case 'remove_gaps':
      project.removeTimelineGaps(withinTransaction)
      return { summary: 'Removed empty timeline intervals', focusTime: state().currentTime }
    case 'set_clip_operation': {
      const clip = clipById(project, command.clipId)
      check(project.setClipOperationById(clip.id, command.operation, command.params, command.enabled,
        { ...withinTransaction, rejectOutOfBounds: true }),
        `Invalid ${command.operation} operation or parameters for clip ${clip.id}`)
      return { summary: `Updated ${command.operation} on clip ${clip.id}`, focusTime: clip.startTime }
    }
    case 'add_transition': {
      const transition = project.addTransitionBetweenClips(command.transitionType, command.leftClipId, command.rightClipId,
        command.duration, withinTransaction)
      check(transition, 'Invalid transition or ineligible video cut')
      return { summary: `Applied ${transition.type} transition`, data: { ...transition }, focusTime: clipById(project, transition.rightClipId).startTime }
    }
    case 'delete_transition': {
      const transition = project.transitions.find((item) => item.id === command.transitionId)
      check(transition, `Unknown transition: ${command.transitionId}`)
      project.deleteTransition(transition.id, withinTransaction)
      return { summary: 'Deleted transition', focusTime: clipById(project, transition.rightClipId).startTime }
    }
    case 'add_audio_fade': {
      const fade = project.addAudioFadeForClip(command.clipId, command.kind, command.duration, withinTransaction)
      check(fade, 'Invalid audio fade or clip without available audio')
      return { summary: `Applied audio fade-${fade.kind}`, data: { ...fade }, focusTime: clipById(project, fade.clipId).startTime + fade.startOffset }
    }
    case 'delete_audio_fade': {
      const fade = project.audioFades.find((item) => item.id === command.fadeId)
      check(fade, `Unknown audio fade: ${command.fadeId}`)
      project.deleteAudioFade(fade.id, withinTransaction)
      return { summary: 'Deleted audio fade', focusTime: clipById(project, fade.clipId).startTime + fade.startOffset }
    }
    case 'set_project_settings': {
      check(command.canvas !== undefined || command.frameRate !== undefined, 'Missing project settings')
      if (command.canvas !== undefined) {
        check(command.canvas && typeof command.canvas === 'object' && !Array.isArray(command.canvas) &&
          Object.keys(command.canvas).every((key) => Object.prototype.hasOwnProperty.call(project.projectSettings.canvas, key)),
        'Invalid canvas settings')
      }
      const settings = {
        ...project.projectSettings,
        ...(command.frameRate !== undefined && { frameRate: command.frameRate }),
        canvas: { ...project.projectSettings.canvas, ...command.canvas }
      }
      check(isProjectSettings(settings), 'Invalid project settings')
      project.setProjectSettings(settings, withinTransaction)
      return { summary: 'Updated project settings' }
    }
    case 'undo':
    case 'redo': {
      check((command.type === 'undo' ? project.historyPast : project.historyFuture).length, `Nothing to ${command.type}`)
      project[command.type]()
      return { summary: command.type === 'undo' ? 'Undid one edit' : 'Redid one edit', focusTime: state().currentTime }
    }
    default: throw new Error('Unknown editor command')
  }
}

function runStep(command: TimelineCommand): AgentCommandResult {
  if (isQuery(command)) return success(query(command))
  const before = state()
  const details = edit(command, before)
  const after = state()
  const ids = changedClipIds(before, after)
  const selectionChanged = !equal(before.selectedClipIds, after.selectedClipIds) ||
    before.selectedClipId !== after.selectedClipId || before.selectedTransitionId !== after.selectedTransitionId
  if (selectionChanged && ['select_clips', 'select_all', 'clear_selection'].includes(command.type)) {
    const old = new Set(before.selectedClipIds)
    const next = new Set(after.selectedClipIds)
    old.forEach((id) => { if (!next.has(id)) ids.add(id) })
    next.forEach((id) => { if (!old.has(id)) ids.add(id) })
    if (before.selectedClipId !== after.selectedClipId) {
      if (before.selectedClipId) ids.add(before.selectedClipId)
      if (after.selectedClipId) ids.add(after.selectedClipId)
    }
  }
  const subtitleIds = changedSubtitleIds(before, after)
  const mutated = ids.size > 0 || subtitleIds.length > 0 || !equal(before.subtitleStyle, after.subtitleStyle) ||
    selectionChanged || before.currentTime !== after.currentTime ||
    !equal(before.projectSettings, after.projectSettings) || before.historyPast !== after.historyPast
  return success(details, mutated, Array.from(ids), subtitleIds)
}

type EditSequence = (apply: (step: EditorCommand) => AgentCommandResult) => void

function runSequence(description: string, sequence: EditSequence): AgentCommandResult {
  const before = state()
  const ids = new Set<string>()
  let focusTime: number | null | undefined
  let mutated = false
  let count = 0
  sequence(step => {
    count++
    try {
      check(step && step.type !== 'batch_edit' && step.type !== 'undo' && step.type !== 'redo' &&
        step.type !== 'save_project' && step.type !== 'import_media', `Cannot batch ${step?.type}`)
      const result = runStep(step)
      check(result.ok, result.error ?? result.summary)
      result.affectedClipIds.forEach((id) => ids.add(id))
      focusTime = result.focusTime ?? focusTime
      mutated ||= result.mutated
      return result
    } catch (error) {
      throw new Error(`Batch edit failed at step #${count}: ${errorMessage(error)} (all changes rolled back)`)
    }
  })
  return success({ summary: `${description} (${count} steps)`, focusTime }, mutated,
    Array.from(ids), changedSubtitleIds(before, state()))
}

function transact(work: () => AgentCommandResult, historyNavigation = false): AgentCommandResult {
  const before = state()
  if (!before.beginHistoryTransaction()) return failure('Another history transaction is active')
  try {
    const result = work()
    state().commitHistoryTransaction(historyNavigation ? withinTransaction : undefined)
    if (historyNavigation) return { ...result, canUndo: state().historyPast.length > 0 }
    if (state().historyPast !== before.historyPast) return markUndoable(result)
    return { ...result, mutated: false, affectedClipIds: [], affectedSubtitleIds: [] }
  } catch (error) {
    state().rollbackHistoryTransaction()
    return failure(errorMessage(error))
  }
}

// Synchronous steps may use IDs returned by earlier splits in the same transaction.
export function executeEditSequence(description: string, sequence: EditSequence) {
  return transact(() => runSequence(description, sequence))
}

function simulate(commands: EditorCommand[]) {
  check(Array.isArray(commands) && commands.length > 0 && commands.length <= 200, 'Batch edit requires 1 to 200 commands')
  const live = state()
  const trial = createProjectStore()
  // Never copy action closures. They point to the live document.
  const data = Object.fromEntries(Object.entries(live).filter(([,value]) => typeof value !== 'function'))
  trial.setState(structuredClone({ ...data, historyPast: [], historyFuture: [], toast: null, clipboard: null }))
  const title = document.title
  try {
    for (const [i,step] of commands.entries()) {
      try {
        check(step && step.type !== 'batch_edit' && step.type !== 'undo' && step.type !== 'redo' &&
          step.type !== 'save_project' && step.type !== 'import_media', 'Cannot batch ' + step?.type)
        if (isQuery(step)) query(step, trial.getState())
        else edit(step, trial.getState(), trial.getState)
      } catch (error) { throw new Error(`Preview failed at step #${i+1}: ${errorMessage(error)}`) }
    }
    const after = trial.getState()
    const summary = (s: ProjectStore) => ({ duration: s.timelineDuration, clips: s.clips.length, cues: s.subtitles.length,
      transitions: s.transitions.length, fades: s.audioFades.length, settings: s.projectSettings })
    return { project: after.buildProjectData(), diff: {
      dryRun: true, documentId: live.documentId, documentRevision: live.documentRevision,
      before: summary(live), after: summary(after), durationDelta: after.timelineDuration - live.timelineDuration,
      affectedClipIds: Array.from(changedClipIds(live, after)).slice(0, 200),
      affectedSubtitleIds: changedSubtitleIds(live, after).slice(0, 200)
    } }
  } finally {
    trial.getState().clearToast()
    document.title = title
  }
}

export async function executeAgentCommand(command: EditorCommand, options?: { readOnly?: boolean; signal?: AbortSignal }): Promise<AgentCommandResult> {
  try {
    options?.signal?.throwIfAborted()
    const dryRun = command.type === 'batch_edit' && command.dryRun === true
    if ((!isQuery(command) && !dryRun) || (command.type === 'get_export_snapshot' && command.commitDrafts)) {
      check(!options?.readOnly, 'Read-only mode is enabled')
      check(!state().loadingProject && !state().merging, 'Editor is busy switching or merging. Inspect the timeline again.')
      const before = state().documentRevision
      check(commitProjectDrafts(), 'Finish the invalid input in the editor first')
      check((command.type !== 'undo' && command.type !== 'redo') || before === state().documentRevision,
        'A local draft was just saved. Inspect the timeline before changing history.')
    }
    if (command.type === 'batch_edit' || command.type === 'get_export_snapshot' ||
        command.type === 'undo' || command.type === 'redo' || command.type === 'save_project') {
      check((command.expectedDocumentId === undefined || command.expectedDocumentId === state().documentId) &&
        (command.expectedRevision === undefined || command.expectedRevision === state().documentRevision),
        'Stale document or revision. Run inspect_timeline and review the plan again.')
    }
    if (isQuery(command)) return success(query(command))
    if (command.type === 'batch_edit') {
      if (dryRun) return success({ summary: 'Simulated edits without changing the project', data: simulate(command.commands).diff })
      check(Array.isArray(command.commands) && command.commands.length >= 1 && command.commands.length <= 200,
        'Batch edit requires 1 to 200 commands')
      const result = executeEditSequence(command.description || 'Batch edit', apply => command.commands.forEach(apply))
      return result.ok ? { ...result, data: { documentId: state().documentId, documentRevision: state().documentRevision,
        duration: state().timelineDuration, affectedClipIds: result.affectedClipIds, affectedSubtitleIds: result.affectedSubtitleIds,
        mutated: result.mutated, summary: result.summary, canUndo: result.canUndo, undoToken: result.undoToken } } : result
    }
    // I/O owns its commit point. Never leave a timeline transaction open across an IPC await.
    if (command.type === 'import_media') {
      check(Array.isArray(command.filePaths) && command.filePaths.length &&
        command.filePaths.every((path) => typeof path === 'string' && path.trim() && !path.includes('\0')), 'Invalid filePaths')
      const { createdClipIds, error } = await state().loadFiles(command.filePaths, { atomic: true, signal: options?.signal })
      check(!error && createdClipIds.length, error ?? 'No clips imported')
      const first = state().clips.find((clip) => clip.id === createdClipIds[0])
      return markUndoable(success({ summary: `Imported ${createdClipIds.length} clips`, data: { createdClipIds }, focusTime: first?.startTime }, true, createdClipIds))
    }
    if (command.type === 'save_project') {
      check(await state().saveProject({ signal: options?.signal }), 'Project save failed or was cancelled')
      check(!state().projectDirty, 'There are newer unsaved edits. Inspect the timeline and save again.')
      return success({ summary: 'Saved project', data: { projectFilePath: state().projectFilePath } }, true)
    }

    return transact(() => runStep(command), command.type === 'undo' || command.type === 'redo')
  } catch (error) {
    return failure(errorMessage(error))
  }
}
