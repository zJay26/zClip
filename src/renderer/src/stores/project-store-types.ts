import type {
  AudioFadeKind,
  AudioFadeSegment,
  ExportProgress,
  FadeParams,
  MediaInfo,
  MediaOperation,
  OperationType,
  ProjectData,
  ProjectSettings,
  RecentProject,
  SubtitleCue,
  SubtitleStyle,
  TimelineClip,
  TimelineTransition,
  TransitionEffectType,
  TransformParams,
  TrimParams
} from '../../../shared/types'

export interface ToastAction {
  label: string
  onSelect: () => void
}

export type SubtitleInput = Omit<SubtitleCue, 'id'> & { id?: string }

export interface ProjectSnapshot {
  missingMediaPaths: string[]
  boundSubtitleSources: SubtitleCue[]
  subtitles: SubtitleCue[]
  selectedSubtitleId: string | null
  subtitleStyle: SubtitleStyle
  clips: TimelineClip[]
  operationsByClip: Record<string, MediaOperation[]>
  transitions: TimelineTransition[]
  audioFades: AudioFadeSegment[]
  selectedTransitionId: string | null
  selectedClipId: string | null
  selectedClipIds: string[]
  lastSelectedClipId: string | null
  linkedGroups: Record<string, boolean>
  timelineDuration: number
  videoTrackCount: number
  audioTrackCount: number
  currentTime: number
  projectSettings: ProjectSettings
}

export interface HistoryEditOptions {
  recordHistory?: boolean
}

export interface ProjectStore {
  /** Changes on every document switch, including reopening the same path. */
  documentId: string
  /** Original bound captions in source-media seconds, including trimmed-out cues. */
  boundSubtitleSources: SubtitleCue[]
  subtitles: SubtitleCue[]
  selectedSubtitleId: string | null
  subtitleStyle: SubtitleStyle
  clips: TimelineClip[]
  transitions: TimelineTransition[]
  audioFades: AudioFadeSegment[]
  selectedTransitionId: string | null
  selectedClipId: string | null
  selectedClipIds: string[]
  lastSelectedClipId: string | null
  linkedGroups: Record<string, boolean>
  clipboard: {
    boundSubtitleSources: SubtitleCue[]
    clips: TimelineClip[]
    operationsByClip: Record<string, MediaOperation[]>
    linkedGroups: Record<string, boolean>
    transitions: TimelineTransition[]
    audioFades: AudioFadeSegment[]
    minStartTime: number
  } | null
  historyPast: ProjectSnapshot[]
  historyFuture: ProjectSnapshot[]
  timelineDuration: number
  videoTrackCount: number
  audioTrackCount: number
  projectSettings: ProjectSettings
  projectFilePath: string | null
  projectDirty: boolean
  documentRevision: number
  recentProjects: RecentProject[]
  autosaveReady: boolean
  missingMediaPaths: string[]

  sourceFile: string | null
  mediaInfo: MediaInfo | null
  loading: boolean
  mediaCacheRevision: number
  refreshMediaAfterCacheClear: () => void
  loadingProject: boolean
  cancelProjectLoad: () => void
  error: string | null

  operations: MediaOperation[]
  operationsByClip: Record<string, MediaOperation[]>

  currentTime: number
  playing: boolean
  duration: number

  exporting: boolean
  exportProgress: ExportProgress | null
  merging: boolean

  toast: { message: string; type: 'info' | 'success' | 'error'; action?: ToastAction } | null

  openFiles: () => Promise<void>
  loadFiles: (filePaths: string[], options?: { atomic?: boolean; signal?: AbortSignal }) => Promise<{ createdClipIds: string[]; error?: string }>
  openFile: () => Promise<void>
  loadFile: (filePath: string) => Promise<void>
  selectClip: (clipId: string, mode?: 'single' | 'add' | 'toggle' | 'range') => void
  selectAllClips: () => void
  clearSelection: () => void
  selectSubtitle: (subtitleId: string | null) => void
  addSubtitle: (cue: SubtitleInput, options?: HistoryEditOptions) => SubtitleCue | null
  updateSubtitle: (id: string, patch: Partial<Omit<SubtitleCue, 'id'>>, options?: HistoryEditOptions) => boolean
  deleteSubtitles: (ids: string[], options?: HistoryEditOptions) => string[]
  replaceSubtitles: (cues: SubtitleInput[], options?: HistoryEditOptions) => SubtitleCue[]
  setSubtitleStyle: (patch: Partial<SubtitleStyle>, options?: HistoryEditOptions) => boolean
  selectTransition: (transitionId: string) => void
  addVideoTrack: () => void
  removeVideoTrack: () => void
  addAudioTrack: () => void
  removeAudioTrack: () => void
  moveClip: (
    clipId: string,
    patch: Partial<Pick<TimelineClip, 'startTime' | 'trackIndex'>>,
    options?: HistoryEditOptions & { moveSelection?: boolean }
  ) => void
  trimClipEdge: (
    clipId: string,
    edge: 'start' | 'end',
    deltaSeconds: number,
    options?: { recordHistory?: boolean }
  ) => void
  splitClipAtPlayhead: () => void
  splitClipAtTime: (time: number, clipId?: string, options?: HistoryEditOptions) => {
    ok: boolean; createdClipIds: string[]; affectedClipIds: string[]; error?: string
  }
  setClipTrimById: (clipId: string, params: Partial<TrimParams>, options?: HistoryEditOptions) => boolean
  setClipOperationById: (
    clipId: string, type: OperationType, params: Record<string, unknown>,
    enabled?: boolean, options?: HistoryEditOptions & { rejectOutOfBounds?: boolean }
  ) => boolean
  copySelectedClips: () => void
  cutSelectedClips: () => void
  pasteCopiedClips: () => void
  mergeSelectedClips: () => Promise<void>
  deleteClip: (clipId: string) => void
  deleteSelectedClips: (options?: { closeGap?: boolean }) => void
  deleteClipsByIds: (clipIds: string[], options?: HistoryEditOptions & { closeGap?: boolean }) => string[]
  removeTimelineGaps: { (): void; (options: HistoryEditOptions): void }
  undo: () => void
  redo: () => void
  beginHistoryTransaction: () => boolean
  commitHistoryTransaction: (options?: HistoryEditOptions) => void
  rollbackHistoryTransaction: () => void
  setCurrentTime: (time: number) => void
  setPlaying: (playing: boolean) => void
  setClipDuration: (clipId: string, duration: number) => void
  activateClip: (clipId: string) => void
  toggleGroupLink: (groupId: string) => void

  updateOperation: (id: string, patch: Partial<MediaOperation>) => void
  setTrim: (params: Partial<TrimParams>) => void
  setSpeed: (rate: number, options?: HistoryEditOptions) => void
  setVolume: (percent: number, options?: HistoryEditOptions) => void
  setPitch: (percent: number, options?: HistoryEditOptions) => void
  setTransform: (params: Partial<TransformParams>, options?: HistoryEditOptions) => void
  setFade: (params: Partial<FadeParams>, options?: HistoryEditOptions) => void
  addTransitionAtTime: (type: TransitionEffectType, time: number, trackIndex: number) => boolean
  addTransitionBetweenClips: (
    type: TransitionEffectType, leftClipId: string, rightClipId: string, duration?: number, options?: HistoryEditOptions
  ) => TimelineTransition | null
  applyTransition: (type: TransitionEffectType) => boolean
  updateTransition: (
    id: string,
    patch: Partial<Pick<TimelineTransition, 'startOffset' | 'endOffset'>>,
    options?: HistoryEditOptions
  ) => void
  deleteTransition: (id: string, options?: HistoryEditOptions) => void
  addAudioFade: (kind: AudioFadeKind) => boolean
  addAudioFadeForClip: (
    clipId: string, kind: AudioFadeKind, duration?: number, options?: HistoryEditOptions
  ) => AudioFadeSegment | null
  updateAudioFade: (
    id: string,
    patch: Partial<Pick<AudioFadeSegment, 'startOffset' | 'endOffset'>>,
    options?: HistoryEditOptions
  ) => void
  deleteAudioFade: (id: string, options?: HistoryEditOptions) => void
  setProjectSettings: (settings: Partial<ProjectSettings>, options?: HistoryEditOptions) => void
  toggleOperation: (type: string, enabled: boolean) => void

  setExporting: (exporting: boolean) => void
  setExportProgress: (progress: ExportProgress | null) => void

  showToast: (message: string, type?: 'info' | 'success' | 'error', action?: ToastAction) => void
  clearToast: () => void
  clearError: () => void

  saveProject: (options?: { signal?: AbortSignal }) => Promise<boolean>
  saveProjectAs: () => Promise<boolean>
  openProject: () => Promise<boolean>
  openProjectFromPath: (filePath: string) => Promise<boolean>
  refreshRecentProjects: () => Promise<void>
  removeRecentProject: (filePath: string) => Promise<void>
  restoreProjectData: (data: ProjectData, filePath?: string | null) => void
  recoverAutosave: (data: ProjectData) => Promise<boolean>
  relinkMissingMedia: () => Promise<boolean>
  buildProjectData: () => ProjectData
  autosaveNow: () => Promise<void>
  clearAutosave: () => Promise<void>
  markProjectDirty: () => void

  getClipTrim: (clipId: string) => { trimStart: number; trimEnd: number }
  getAudioOperationsForSelection: () => MediaOperation[]
  getMergeSelectionState: () => {
    canMerge: boolean
    disabledReason: string | null
    logicalSelectionCount: number
    hasVideoSelection: boolean
    hasAudioSelection: boolean
  }

  reset: () => void
}
