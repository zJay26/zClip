import type {
  AudioFadeKind, AudioFadeSegment, CanvasSettings, ClipTrack, MediaOperation, OperationType,
  ProjectSettings, SubtitleCue, SubtitleStyle, TimelineTransition, TransitionEffectType
} from './types'

export type TranscriptionEngineKind = 'auto' | 'whisper-cpp' | 'whisper-cli' | 'local-http'

export interface TranscriptionConfig {
  engine: TranscriptionEngineKind
  whisperCppPath: string
  modelPath: string
  whisperCliPath: string
  localHttpUrl: string
  language: string
}

export interface AssistantConfig {
  enabled: boolean
  baseUrl: string
  model: string
  hasApiKey?: boolean
}

export interface AssistantRunRequest { prompt: string }
export interface AssistantStepSummary { tool: string; summary: string; ok: boolean; mutated: boolean }
export interface AssistantRunResult {
  ok: boolean
  reply: string
  steps: AssistantStepSummary[]
  mutated: boolean
  error?: string
}
export interface AssistantConnectionTestResult { ok: boolean; latencyMs: number; message: string }

export interface AgentSettings {
  mcpEnabled: boolean
  mcpPort: number
  readOnlyMode: boolean
  allowedDirectories: string[]
  transcription: TranscriptionConfig
  assistant: AssistantConfig
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  mcpEnabled: false,
  mcpPort: 47921,
  readOnlyMode: false,
  allowedDirectories: [],
  transcription: {
    engine: 'auto', whisperCppPath: '', modelPath: '', whisperCliPath: '', localHttpUrl: '', language: 'auto'
  },
  assistant: { enabled: false, baseUrl: '', model: '' }
}

export interface McpServerStatus {
  enabled: boolean
  running: boolean
  url: string | null
  port: number | null
  tokenPreview: string | null
  connectionFilePath: string | null
  readOnlyMode: boolean
  lastError: string | null
  activeRequests: number
}

export interface TimeInterval {
  start: number
  end: number
  duration: number
}

export interface TimelineMappedInterval {
  mediaStart: number
  mediaEnd: number
  timelineStart: number | null
  timelineEnd: number | null
  duration: number
}

interface MediaAnalysisResult {
  filePath: string
  clipId?: string
  cached: boolean
}

export interface SilenceDetectionResult extends MediaAnalysisResult {
  noiseDb: number
  minDuration: number
  silences: TimelineMappedInterval[]
  speechSegments: TimelineMappedInterval[]
  totalSilenceDuration: number
  mediaDuration: number
}

export interface LoudnessAnalysisResult extends MediaAnalysisResult {
  integratedLufs: number
  loudnessRangeLu: number
  truePeakDbtp: number
  targetLufs: number
  recommendedVolumePercent: number
}

export interface SceneCutPoint {
  mediaTime: number
  timelineTime: number | null
  score: number
}

export interface SceneDetectionResult extends MediaAnalysisResult {
  threshold: number
  scenes: SceneCutPoint[]
}

export interface ExtractedFrame {
  mediaTime: number
  timelineTime: number | null
  filePath: string
  width: number
  height: number
  mimeType: 'image/jpeg'
  base64?: string
}

export interface ExtractFramesResult extends MediaAnalysisResult {
  frames: ExtractedFrame[]
}

export interface SilenceOptions { clip?: AgentClipSummary; noiseDb?: number; minDuration?: number; padding?: number }
export interface LoudnessOptions { clip?: AgentClipSummary; targetLufs?: number }
export interface SceneOptions { clip?: AgentClipSummary; threshold?: number; minInterval?: number; maxScenes?: number }
export interface FrameOptions { clip?: AgentClipSummary; timestamps?: number[]; count?: number; width?: number; includeBase64?: boolean }
export type AgentSettingsUpdate = Partial<Omit<AgentSettings, 'allowedDirectories' | 'assistant' | 'transcription'>> & {
  assistant?: Partial<Omit<AssistantConfig, 'hasApiKey'>>
  transcription?: Partial<TranscriptionConfig>
}
export type McpClientConfigs = Record<'claudeCode' | 'codex' | 'cursor' | 'claudeDesktop' | 'streamableHttp', string>

export type LocalEngineKind = Exclude<TranscriptionEngineKind, 'auto'>
export interface TranscriptionEngineStatus {
  ready: boolean
  activeEngine: LocalEngineKind | null
  engines: Array<{ kind: LocalEngineKind; available: boolean; detail: string }>
}
export interface TranscriptionOptions { clip?: AgentClipSummary; language?: string }
export interface TranscriptSearchOptions {
  query: string
  clips: AgentClipSummary[]
  subtitles: SubtitleCue[]
  clipId?: string
  caseSensitive?: boolean
  regex?: boolean
  includeTranscripts?: boolean
  includeSubtitles?: boolean
}

export interface TranscriptWord {
  text: string
  start: number
  end: number
  confidence?: number
}

export interface TranscriptSegment {
  id: string
  start: number
  end: number
  text: string
  speaker?: string
  words?: TranscriptWord[]
}

export interface ClipTranscript extends MediaAnalysisResult {
  engine: string
  language: string
  generatedAt: string
  segments: TranscriptSegment[]
  fullText: string
}

export interface TranscriptSearchMatch {
  source: 'transcript' | 'subtitle'
  clipId?: string
  subtitleId?: string
  filePath?: string
  text: string
  mediaStart?: number
  mediaEnd?: number
  timelineStart: number | null
  timelineEnd: number | null
}

export interface AgentActionLogEntry {
  undoToken?: string
  id: string
  timestamp: string
  source: 'mcp' | 'assistant' | 'recipe'
  clientName?: string
  tool: string
  summary: string
  status: 'running' | 'success' | 'error'
  mutated: boolean
  durationMs?: number
  focusTime?: number | null
  affectedClipIds?: string[]
  affectedSubtitleIds?: string[]
  error?: string
}

export interface AgentActivityEvent {
  type: 'start' | 'complete' | 'error'
  entry: AgentActionLogEntry
}

export interface AgentClipSummary {
  isImage?: boolean
  id: string
  groupId: string
  filePath: string
  fileName: string
  track: ClipTrack
  trackIndex: number
  startTime: number
  timelineEnd: number
  visibleDuration: number
  mediaDuration: number
  trimStart: number
  trimEnd: number
  speedRate: number
  linked: boolean
  embeddedAudioEnabled: boolean
  hasVideo: boolean
  hasAudio: boolean
  width: number
  height: number
  fps: number
  operationsSummary: Omit<MediaOperation, 'id'>[]
}

export interface AgentProjectStateSummary {
  documentId?: string
  documentRevision?: number
  subtitles: SubtitleCue[]
  subtitleStyle: SubtitleStyle
  selectedSubtitleId: string | null
  projectFilePath: string | null
  projectDirty: boolean
  currentTime: number
  timelineDuration: number
  videoTrackCount: number
  audioTrackCount: number
  projectSettings: ProjectSettings
  selectedClipIds: string[]
  selectedTransitionId: string | null
  canUndo: boolean
  canRedo: boolean
  historyPastCount: number
  historyFutureCount: number
  clips: AgentClipSummary[]
  transitions: TimelineTransition[]
  audioFades: AudioFadeSegment[]
}

export interface RevisionGuard {
  expectedDocumentId?: string
  expectedRevision?: number
}

export type EditorCommand =
  | { type: 'inspect_timeline'; startTime?: number; endTime?: number; offset?: number; limit?: number; includeText?: boolean }
  | { type: 'cut_ranges'; clipId: string; ranges: { startTime: number; endTime: number }[]; closeGap?: boolean }
  | { type: 'list_subtitles'; query?: string }
  | ({ type: 'add_subtitle' } & Omit<SubtitleCue, 'id'>)
  | { type: 'update_subtitle'; subtitleId: string; startTime?: number; endTime?: number; text?: string; speaker?: string; title?: SubtitleCue['title'] }
  | { type: 'delete_subtitles'; subtitleIds: string[] }
  | { type: 'replace_subtitles'; cues: Array<Omit<SubtitleCue, 'id'>>; append?: boolean }
  | { type: 'set_subtitle_style'; style: Partial<SubtitleStyle> }
  | { type: 'import_srt'; content: string; replace?: boolean; offsetSeconds?: number }
  | { type: 'export_srt' }
  | ({ type: 'get_export_snapshot'; previewCommands?: EditorCommand[]; commitDrafts?: boolean } & RevisionGuard)
  | { type: 'get_project_state' }
  | { type: 'list_clips'; track?: ClipTrack }
  | { type: 'get_playhead' }
  | { type: 'seek'; time: number }
  | { type: 'select_clips'; clipIds: string[]; mode?: 'replace' | 'add' }
  | { type: 'select_all' }
  | { type: 'clear_selection' }
  | { type: 'import_media'; filePaths: string[] }
  | { type: 'split_clip'; time: number; clipId?: string }
  | { type: 'trim_clip'; clipId: string; trimStart?: number; trimEnd?: number; edge?: 'start' | 'end'; deltaSeconds?: number }
  | { type: 'move_clip'; clipId: string; startTime: number; trackIndex?: number }
  | { type: 'delete_clips'; clipIds: string[]; closeGap?: boolean }
  | { type: 'remove_gaps' }
  | { type: 'set_clip_operation'; clipId: string; operation: OperationType; params: Record<string, unknown>; enabled?: boolean }
  | { type: 'add_transition'; transitionType: TransitionEffectType; leftClipId: string; rightClipId: string; duration?: number }
  | { type: 'delete_transition'; transitionId: string }
  | { type: 'add_audio_fade'; clipId: string; kind: AudioFadeKind; duration?: number }
  | { type: 'delete_audio_fade'; fadeId: string }
  | { type: 'set_project_settings'; canvas?: Partial<CanvasSettings>; frameRate?: number }
  | ({ type: 'undo' } & RevisionGuard)
  | ({ type: 'redo' } & RevisionGuard)
  | ({ type: 'save_project' } & RevisionGuard)
  | ({ type: 'batch_edit'; description?: string; commands: EditorCommand[]; dryRun?: boolean } & RevisionGuard)

export interface AgentCommandResult<T = unknown> {
  undoToken?: string
  ok: boolean
  data?: T
  error?: string
  summary: string
  mutated: boolean
  affectedClipIds: string[]
  affectedSubtitleIds: string[]
  focusTime?: number | null
  canUndo: boolean
}
