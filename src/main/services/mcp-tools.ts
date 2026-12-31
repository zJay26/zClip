import fs from 'node:fs/promises'
import path from 'node:path'
import type { BrowserWindow } from 'electron'
import type { AgentCommandResult, AgentProjectStateSummary, AgentSettings, EditorCommand, FrameOptions,
  LoudnessOptions, SceneOptions, SilenceOptions, TranscriptSearchOptions, ClipTranscript } from '../../shared/agent-types'
import { transcriptToSubtitles } from '../../shared/transcript-timing'
import { transcribeMedia, getCachedTranscript, searchTranscriptsAndSubtitles } from './transcription-service'
import type { ExportOptions } from '../../shared/types'
import { isProjectData, MAX_SUBTITLE_CUES, MAX_SUBTITLE_WORDS } from '../../shared/project-validation'
import { normalizeTimelineTransitions } from '../../shared/transition-utils'
import { assertAuthorizedMediaPath, authorizeMediaPath, isMediaPathAuthorized, isSupportedMediaPath } from '../security/media-access'
import { canonicalOutputPath, isPathWithinAllowedDirectories } from './mcp-config'
import { authorizeExportSources, validateExportOptions } from './export-validation'
import { startTimelineExport } from './export-service'
import { getMediaInfo } from './media-engine'
import { analyzeLoudness, detectScenes, detectSilence, extractFrames } from './media-analysis'
import { McpRegistry, textResult, type Schema, type ToolDefinition } from './mcp-registry'
import { registerWorkflow, guards } from './mcp-workflow'

export interface McpHost {
  settings(): AgentSettings
  version: string
  command(command: EditorCommand, signal: AbortSignal): Promise<AgentCommandResult>
  window(): BrowserWindow
}

const str: Schema = { type: 'string', minLength: 1 }
const num: Schema = { type: 'number' }
const int: Schema = { type: 'integer' }
const bool: Schema = { type: 'boolean' }
const obj: Schema = { type: 'object' }
const choices = (...values: string[]): Schema => ({ type: 'string', enum: values })
const array = (items: Schema, maxItems: number): Schema => ({ type: 'array', items, minItems: 1, maxItems })
const fields = (properties: Record<string, Schema> = {}, required: string[] = []): Schema =>
  ({ type: 'object', properties, required, additionalProperties: false })
const canvas = fields({ preset: choices('source', 'landscape', 'portrait', 'square', 'social', 'custom'),
  width: int, height: int, backgroundColor: str })
const operations = choices('trim', 'speed', 'volume', 'pitch', 'transform', 'fade', 'privacy', 'crop')
const transitions = choices('crossfade', 'fadeblack', 'fadewhite', 'wipeleft', 'wiperight', 'slideleft', 'slideright')
const timedText = { startTime: num, endTime: num, text: str }
const timingRequired = ['startTime', 'endTime', 'text']
const word = fields({ ...timedText, confidence: { type: 'number', minimum: 0, maximum: 1 } }, timingRequired)
const title = fields({ x:num, y:num, fontSize:num, fontColor:str, backgroundColor:str, backgroundOpacity:num, bold:bool },
  ['x','y','fontSize','fontColor','backgroundColor','backgroundOpacity','bold'])
const cueFields = { ...timedText, title, speaker: str, clipId: str, words: { ...array(word, MAX_SUBTITLE_WORDS), minItems: 0 } }
const subtitleStyle = fields({ fontFamily: str, fontSize: num, fontColor: str, backgroundColor: str,
  backgroundOpacity: num, outlineColor: str, outlineWidth: num, position: choices('bottom', 'center', 'top'), marginV: num })

function editor(name: EditorCommand['type'], description: string, inputSchema = fields(), mutating = true): ToolDefinition {
  return { name, description, inputSchema, mutating }
}

const editorTools = [
  editor('inspect_timeline', 'Start here. Compact timeline window (seconds, end exclusive), clip IDs, frame numbers, eligible cuts, effects and document guard for batch_edit. Page with offset. Text opt-in.',
    fields({ startTime: num, endTime: num, offset:int, limit:{ type:'integer',minimum:1,maximum:100 }, includeText:bool }), false),
  editor('cut_ranges', 'Delete nonoverlapping timeline ranges inside one clip and linked media, in one edit. Ripple empty gaps by default. Times are relative to timeline zero before this command.',
    fields({ clipId:str, ranges:array(fields({startTime:num,endTime:num},['startTime','endTime']),100), closeGap:bool },['clipId','ranges'])),
  editor('list_subtitles', 'List timeline subtitles in time order, optionally filtering their text.', fields({ query: { type: 'string' } }), false),
  editor('add_subtitle', 'Add a caption at timeline seconds. Optional clipId binds it to a clip. Supply title to draw independent text: x/y and backgroundOpacity in percent, fontSize 12-300 px, colors #RRGGBB.', fields(cueFields, timingRequired)),
  editor('update_subtitle', 'Edit a subtitle or title by ID.', fields({ subtitleId: str, ...timedText, title, speaker: str }, ['subtitleId'])),
  editor('delete_subtitles', 'Delete subtitles by ID.', fields({ subtitleIds: array(str, MAX_SUBTITLE_CUES) }, ['subtitleIds'])),
  editor('replace_subtitles', 'Replace all subtitles. An empty list clears the track.',
    fields({ cues: { ...array(fields(cueFields, timingRequired), MAX_SUBTITLE_CUES), minItems: 0 } }, ['cues'])),
  editor('set_subtitle_style', 'Update the project subtitle appearance.', fields({ style: subtitleStyle }, ['style'])),
  editor('import_srt', 'Append SRT text or replace existing subtitles. offsetSeconds shifts imported cues.',
    fields({ content: str, replace: bool, offsetSeconds: num }, ['content'])),
  editor('export_srt', 'Return all project subtitles as SRT text.', fields(), false),
  editor('get_project_state', 'Read the live project, tracks, selection, effects and clip summaries.', fields(), false),
  editor('list_clips', 'List clip summaries, optionally filtered by track.', fields({ track: choices('video', 'audio') }), false),
  editor('get_playhead', 'Read playhead and timeline duration in seconds.', fields(), false),
  editor('seek', 'Move the playhead to a timeline time in seconds.', fields({ time: num }, ['time'])),
  editor('select_clips', 'Replace or extend the current clip selection.', fields({ clipIds: array(str, 10000), mode: choices('replace', 'add') }, ['clipIds'])),
  editor('select_all', 'Select all clips in the current timeline.'),
  editor('clear_selection', 'Clear the timeline selection.'),
  editor('import_media', 'Import supported media files from allowed directories as one edit.', fields({ filePaths: array(str, 200) }, ['filePaths'])),
  editor('split_clip', 'Split a clip at a timeline time in seconds. Omit clipId to use the editor selection.', fields({ time: num, clipId: str }, ['time'])),
  editor('trim_clip', 'Set absolute media trim bounds, or move an edge by deltaSeconds.', fields({ clipId: str, trimStart: num, trimEnd: num, edge: choices('start', 'end'), deltaSeconds: num }, ['clipId'])),
  editor('move_clip', 'Move a clip to a timeline start time and optional track index.', fields({ clipId: str, startTime: num, trackIndex: int }, ['clipId', 'startTime'])),
  editor('delete_clips', 'Delete specified clips and optionally close their gap.', fields({ clipIds: array(str, 10000), closeGap: bool }, ['clipIds'])),
  editor('remove_gaps', 'Close empty intervals in the timeline.'),
  editor('set_clip_operation', 'Set enabled=true to apply. speed {rate:0.1..16} (still duration=trimmed seconds/rate), volume/pitch {percent}, transform {fit,scale,x,y,rotation,opacity,flipX,flipY}, fade {fadeIn,fadeOut}, crop {x,y,width,height} in integer source pixels before transform, privacy {mode:mosaic|blur,x,y,width,height,strength} with source region in percent, strength 1..100.', fields({ clipId: str, operation: operations, params: obj, enabled: bool }, ['clipId', 'operation', 'params'])),
  editor('add_transition', 'Apply a transition between adjacent video clips.', fields({ transitionType: transitions, leftClipId: str, rightClipId: str, duration: num }, ['transitionType', 'leftClipId', 'rightClipId'])),
  editor('delete_transition', 'Remove a transition by ID.', fields({ transitionId: str }, ['transitionId'])),
  editor('add_audio_fade', 'Apply a fade-in or fade-out to an audio-capable clip.', fields({ clipId: str, kind: choices('in', 'out'), duration: num }, ['clipId', 'kind'])),
  editor('delete_audio_fade', 'Remove an audio fade by ID.', fields({ fadeId: str }, ['fadeId'])),
  editor('set_project_settings', 'Update the canvas or project frame rate.', fields({ canvas, frameRate: num })),
  editor('undo', 'Undo one timeline edit. Pass the last observed document and revision to protect newer user edits.', fields(guards)),
  editor('redo', 'Redo one timeline edit if the revision still matches.', fields(guards)),
  editor('save_project', 'Save through the editor. May open a file picker for a new project. Use save_project_copy for unattended checkpoints.', fields(guards))
]

async function runCommand(host: McpHost, command: EditorCommand, signal: AbortSignal) {
  signal.throwIfAborted()
  const result = await host.command(command, signal)
  if (!result.ok) throw new Error(result.error ?? result.summary)
  return result
}

async function allowedPath(input: string, host: McpHost) {
  const real = await canonicalOutputPath(input)
  if (!await isPathWithinAllowedDirectories(real, host.settings().allowedDirectories)) throw new Error('Path outside allowed directories')
  return real
}

async function importPath(input: string, host: McpHost) {
  const file = await allowedPath(input, host)
  if (!isSupportedMediaPath(input) || !isSupportedMediaPath(file) || !(await fs.stat(file)).isFile()) throw new Error('Unsupported media file')
  return file
}

type MediaTarget = { clipId?: string; filePath?: string }
async function resolveMedia(args: MediaTarget, host: McpHost, signal: AbortSignal) {
  if (args.clipId) {
    const state = (await runCommand(host, { type: 'get_project_state' }, signal)).data as AgentProjectStateSummary
    const clip = state.clips.find(c => c.id === args.clipId)
    if (!clip) throw new Error('Unknown clip ID')
    return { file: await assertAuthorizedMediaPath(clip.filePath), clip }
  }
  const input = args.filePath!
  const real = await canonicalOutputPath(input)
  if (!isMediaPathAuthorized(real) && !isMediaPathAuthorized(input)) authorizeMediaPath(await importPath(input, host))
  return { file: await assertAuthorizedMediaPath(input), clip: undefined }
}

export function registerBuiltinTools(registry: McpRegistry, host: McpHost) {
  const batchSteps = editorTools.filter(d => !['undo', 'redo', 'save_project', 'import_media'].includes(d.name))
    .map(d => fields({ type: choices(d.name), ...d.inputSchema.properties }, ['type', ...d.inputSchema.required ?? []]))
  const steps = array({ oneOf: batchSteps }, 200)
  const batch: ToolDefinition = {
    ...editor('batch_edit', 'Simulate with dryRun=true to inspect the diff. Then pass the same commands with expectedDocumentId and expectedRevision for one undoable transaction. Failure rolls back all steps.',
      fields({ description: str, commands: steps, dryRun:bool, ...guards }, ['commands']), false),
    mutatesWhen: args => args.dryRun !== true
  }
  for (const tool of [...editorTools, batch]) {
    registry.registerTool<Record<string, unknown>>(tool, async (args, signal) => {
      const command = { ...args, type: tool.name } as EditorCommand
      if (command.type === 'import_media') {
        const paths = await Promise.all(command.filePaths.map(p => importPath(p, host)))
        paths.forEach(authorizeMediaPath)
        command.filePaths = paths
      }
      const result = await runCommand(host, command, signal)
      const { summary, affectedClipIds, affectedSubtitleIds, focusTime, mutated, undoToken } = result
      const output = command.type === 'export_srt' && typeof result.data === 'string'
        ? { content: [{ type: 'text' as const, text: result.data }] }
        : textResult(result.data ?? result)
      return { ...output, activity: { summary, affectedClipIds, affectedSubtitleIds, focusTime, mutated, undoToken } }
    })
  }
  function media(name: string, description: string, options: Record<string, Schema> = {}): ToolDefinition {
    return { name, description: description + ' Supply one project clipId or absolute filePath.', mutating: false,
      inputSchema: { ...fields({ clipId: str, filePath: str, ...options }), oneOf: [{ required: ['clipId'] }, { required: ['filePath'] }] } }
  }
  async function project(signal: AbortSignal) {
    return (await runCommand(host, { type: 'get_project_state' }, signal)).data as AgentProjectStateSummary
  }
  async function subtitleTarget(file: string, state: AgentProjectStateSummary, clipId?: string) {
    const candidates = clipId ? state.clips.filter(c => c.id === clipId) : state.clips
    const targets = []
    for (const candidate of candidates) {
      if (path.relative(candidate.filePath, file) === '' || await fs.realpath(candidate.filePath).catch(() => null) === file) targets.push(candidate)
    }
    if (clipId && !targets.length) throw new Error('The source clip was removed or relinked')
    const target = targets.find(c => c.track === 'video') ?? targets[0]
    if (target && targets.some(c => c.groupId !== target.groupId || c.startTime !== target.startTime ||
        c.trimStart !== target.trimStart || c.trimEnd !== target.trimEnd || c.speedRate !== target.speedRate)) {
      throw new Error('This file has multiple timeline placements. Supply a clipId.')
    }
    return target
  }
  registry.registerTool<MediaTarget>(media('get_transcript', 'Read the latest cached local transcript.'), async (args, signal) => {
    const { file, clip } = await resolveMedia(args, host, signal)
    const transcript = await getCachedTranscript(file)
    return textResult(transcript ? { ...transcript, clipId: clip?.id } : { cached: false, message: 'Run transcribe_clip first.' })
  })
  registry.registerTool<MediaTarget & { language?: string; addToSubtitles?: boolean; replaceSubtitles?: boolean }>(
    { ...media('transcribe_clip', 'Transcribe locally. Optionally append or replace subtitles. Files outside the timeline use media time from zero.',
      { language: str, addToSubtitles: bool, replaceSubtitles: bool }), mutatesWhen: args => args.addToSubtitles === true }, async (args, signal) => {
      const { file, clip } = await resolveMedia(args, host, signal)
      const initial = args.addToSubtitles ? await project(signal) : undefined
      const placement = initial ? await subtitleTarget(file, initial, clip?.id) : clip
      const transcript = await transcribeMedia(file, { config: host.settings().transcription, language: args.language, clip: placement, signal })
      if (!args.addToSubtitles) return textResult(transcript)
      // Re-read after potentially long inference. Clips may have moved, changed speed, or been deleted.
      const state = await project(signal)
      if (initial?.projectFilePath !== state.projectFilePath) throw new Error('The active project changed during transcription')
      const target = placement ? await subtitleTarget(file, state, placement.id) : undefined
      const cues = transcriptToSubtitles(transcript, target)
      if (!cues.length && !args.replaceSubtitles) return textResult(transcript)
      if (host.settings().readOnlyMode) throw new Error('Read-only mode is enabled')
      // Large transcripts exceed the editor's 200-command batch limit. Preserve IDs on append.
      const edit: EditorCommand = args.replaceSubtitles || cues.length > 200
        ? { type: 'replace_subtitles', cues, ...(!args.replaceSubtitles && { append: true }) }
        : { type: 'batch_edit', commands: cues.map(cue => ({ type: 'add_subtitle', ...cue })) }
      const { mutated, affectedSubtitleIds, focusTime, summary, undoToken } = await runCommand(host, edit, signal)
      return { ...textResult(transcript), activity: { mutated, affectedSubtitleIds, focusTime, summary, undoToken } }
    })
  registry.registerTool<Omit<TranscriptSearchOptions, 'clips' | 'subtitles'>>({
    name: 'search_transcript', description: 'Find dialogue in cached transcripts and project subtitles, ordered by timeline time.',
    mutating: false, inputSchema: fields({ query: str, clipId: str, caseSensitive: bool, includeSubtitles: bool, includeTranscripts: bool }, ['query'])
  }, async (args, signal) => {
    const { clips, subtitles } = await project(signal)
    const targets = clips.filter(c => !args.clipId || args.clipId === c.id)
    if (args.includeTranscripts !== false) {
      for (const clip of targets) clip.filePath = await assertAuthorizedMediaPath(clip.filePath)
    }
    return textResult(await searchTranscriptsAndSubtitles({ ...args, clips: targets, subtitles }))
  })
  registry.registerResource({ uri: 'zclip://project/transcripts', name: 'Project transcripts', description: 'Cached media transcripts by project clip' },
    async signal => {
      const { clips } = await project(signal)
      const transcripts: ClipTranscript[] = []
      const byFile = new Map<string, ClipTranscript | null>()
      for (const clip of clips) {
        signal.throwIfAborted()
        const file = await assertAuthorizedMediaPath(clip.filePath)
        if (!byFile.has(file)) byFile.set(file, await getCachedTranscript(file))
        const transcript = byFile.get(file)
        if (transcript) transcripts.push({ ...transcript, clipId: clip.id })
      }
      return transcripts
    })
  registry.registerTool<MediaTarget>(media('probe_media', 'Read media metadata.'), async (args, signal) =>
    textResult(await getMediaInfo((await resolveMedia(args, host, signal)).file, signal)))
  registry.registerTool<MediaTarget & SilenceOptions>(media('detect_silence', 'Find silence and complementary speech in media and timeline seconds.',
    { noiseDb: num, minDuration: num, padding: num }), async (args, signal) => {
    const { file, clip } = await resolveMedia(args, host, signal)
    return textResult(await detectSilence(file, { ...args, clip, signal }))
  })
  registry.registerTool<MediaTarget & LoudnessOptions>(media('analyze_loudness', 'Measure EBU R128 loudness, true peak and recommended gain (default target -14 LUFS).',
    { targetLufs: num }), async (args, signal) => {
    const { file, clip } = await resolveMedia(args, host, signal)
    return textResult(await analyzeLoudness(file, { ...args, clip, signal }))
  })
  registry.registerTool<MediaTarget & SceneOptions>(media('detect_scenes', 'Detect scene changes with normalized threshold (0.05–0.95) and minimum spacing in seconds.',
    { threshold: num, minInterval: num, maxScenes: int }), async (args, signal) => {
    const { file, clip } = await resolveMedia(args, host, signal)
    return textResult(await detectScenes(file, { ...args, clip, signal }))
  })
  registry.registerTool<MediaTarget & FrameOptions & { includeImages?: boolean }>(media('extract_frames',
    'Extract up to 12 JPEGs at media timestamps or evenly spaced across the visible range. Images are included by default.',
    { timestamps: array(num, 12), count: int, width: int, includeImages: bool }), async (args, signal) => {
    const { file, clip } = await resolveMedia(args, host, signal)
    const result = await extractFrames(file, { ...args, clip, signal, includeBase64: args.includeImages !== false })
    const output = textResult({ ...result, frames: result.frames.map(({ base64: _data, ...metadata }) => metadata) })
    for (const frame of result.frames) {
      if (frame.base64) output.content.push({ type: 'image', data: frame.base64, mimeType: frame.mimeType })
    }
    return output
  })
  const outputFields = { outputPath: str, format: choices('mp4', 'mov', 'mkv', 'webm', 'gif', 'webp', 'mp3', 'wav', 'flac', 'aac', 'opus'),
      resolution: choices('original', '1080p', '720p', '480p'), quality: choices('ultra_high', 'high', 'medium', 'low', 'ultra_low', 'custom'),
      subtitleMode: choices('burn_in', 'soft', 'none'), customOptions: obj, targetSizeMB: num,
      range: fields({ startTime: num, endTime: num }, ['startTime', 'endTime']), gifLoop: choices('infinite', 'once') }
  const required = ['outputPath', 'format', 'resolution', 'quality']
  registry.registerTool<ExportOptions & import('../../shared/agent-types').RevisionGuard>({ name: 'export_timeline',
    description: 'Render a timeline snapshot to a new allowed path. Optional targetSizeMB for MP4/MOV/MKV/WebM. For longer jobs use export_batch.',
    mutating: true, inputSchema: fields({ ...outputFields, ...guards }, required) }, async (args, signal) => {
    const started = Date.now()
    const outputPath = await allowedPath(args.outputPath, host)
    const options = { ...args, outputPath }
    validateExportOptions(options)
    const project = (await runCommand(host, { type: 'get_export_snapshot', commitDrafts: true, expectedDocumentId: args.expectedDocumentId,
      expectedRevision: args.expectedRevision }, signal)).data
    if (!isProjectData(project)) throw new Error('Invalid export timeline')
    await authorizeExportSources(project.clips.map(c => c.filePath), outputPath)
    signal.throwIfAborted()
    await fs.mkdir(path.dirname(outputPath), { recursive: true })
    await startTimelineExport(project.clips, project.operationsByClip, { ...options, projectSettings: project.projectSettings }, host.window(),
      normalizeTimelineTransitions(project.transitions, project.clips, project.operationsByClip), project.audioFades,
      project.subtitles, project.subtitleStyle, signal, true)
    signal.throwIfAborted()
    return textResult({ outputPath, fileSize: (await fs.stat(outputPath)).size, durationMs: Date.now() - started })
  })

  registry.registerResource({ uri: 'zclip://project/state', name: 'Project state', description: 'Live project summary' },
    async signal => (await runCommand(host, { type: 'get_project_state' }, signal)).data)
  registry.registerResource({ uri: 'zclip://project/subtitles', name: 'Project subtitles', description: 'Timeline subtitle cues in time order' },
    async signal => (await runCommand(host, { type: 'list_subtitles' }, signal)).data)
  registry.registerResource({ uri: 'zclip://project/clips', name: 'Project clips', description: 'All timeline clip summaries' },
    async signal => (await runCommand(host, { type: 'list_clips' }, signal)).data)
  registry.registerResource({ uri: 'zclip://agent/capabilities', name: 'Agent capabilities', description: 'Server version, permissions and tools' },
    async () => ({ version: host.version, readOnlyMode: host.settings().readOnlyMode,
      allowedDirectoriesCount: host.settings().allowedDirectories.length, tools: registry.listTools().map(t => t.name) }))
  return registerWorkflow(registry, host, steps, fields(outputFields, required), input => allowedPath(input, host))
}
