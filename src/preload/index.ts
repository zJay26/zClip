// ============================================================
// Preload Script — contextBridge 暴露安全 API 给渲染进程
// ============================================================

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC_CHANNELS } from '../shared/types'
import { agentApi, transcriptApi } from './agent'
import type {
  MediaInfo,
  ProxyMode,
  MediaOperation,
  AudioFadeSegment,
  CacheStats,
  ExportOptions,
  SubtitleCue,
  SubtitleStyle,
  ExportProgress,
  ProjectData,
  RecentProject,
  TimelineClip,
  TimelineTransition,
  TimelinePreviewOptions,
  TimelinePreviewResult
} from '../shared/types'
import type { AppCloseDecision, WindowThemePreference } from '../shared/types'
import type { UpdateState } from '../shared/update-types'
import type { ExportBatchRequest, ExportBatchResult } from '../shared/export-batch'

type AgentAPI = typeof agentApi & typeof transcriptApi
export interface ElectronAPI extends AgentAPI {
  getUpdateState: () => Promise<UpdateState>
  setUpdateAutoCheck: (enabled: boolean) => Promise<UpdateState>
  selectUpdateDirectory: () => Promise<UpdateState>
  checkForUpdates: () => Promise<UpdateState>
  downloadUpdate: () => Promise<UpdateState>
  cancelUpdateDownload: () => Promise<void>
  installUpdate: () => Promise<boolean>
  onUpdateState: (callback: (state: UpdateState) => void) => () => void
  // File operations
  openFile: () => Promise<string | null>
  openFiles: () => Promise<string[] | null>
  resolveDroppedFiles: (files: File[]) => Promise<string[]>
  getMediaInfo: (filePath: string) => Promise<{ success: boolean; data?: MediaInfo; error?: string }>
  preparePlayback: (filePath: string, mode?: ProxyMode) => Promise<{ success: boolean; playbackPath?: string; playbackIsProxy?: boolean; error?: string }>
  prepareAudioPitch: (filePath: string, pitchPercent: number) => Promise<{ success: boolean; playbackPath?: string; error?: string }>
  getTimelinePreview: (filePath: string, options: TimelinePreviewOptions) => Promise<{ success: boolean; data?: TimelinePreviewResult; error?: string }>
  // Project
  showProjectSaveDialog: (defaultName: string) => Promise<string | null>
  showProjectOpenDialog: () => Promise<string | null>
  saveProjectFile: (filePath: string, data: ProjectData) => Promise<{ success: boolean; error?: string }>
  openProjectFile: (filePath: string) => Promise<{ success: boolean; data?: ProjectData; error?: string }>
  getRecentProjects: () => Promise<RecentProject[]>
  removeRecentProject: (filePath: string) => Promise<RecentProject[]>
  saveAutosave: (data: ProjectData) => Promise<{ success: boolean; error?: string }>
  getAutosave: () => Promise<ProjectData | null>
  clearAutosave: () => Promise<{ success: boolean; error?: string }>
  getCacheStats: () => Promise<CacheStats>
  clearMediaCaches: () => Promise<CacheStats>
  // Export
  exportBatch: (payload: ExportBatchRequest) => Promise<ExportBatchResult>
  onBatchItem: (callback: (index: number) => void) => () => void
  showSaveDialog: (defaultName: string) => Promise<string | null>
  startExport: (payload: {
    mediaInfo?: MediaInfo
    operations?: MediaOperation[]
    clips?: TimelineClip[]
    operationsByClip?: Record<string, MediaOperation[]>
    transitions?: TimelineTransition[]
    audioFades?: AudioFadeSegment[]
    subtitles?: SubtitleCue[]
    subtitleStyle?: SubtitleStyle
    exportOptions: ExportOptions
  }) => Promise<{ success: boolean; error?: string }>
  cancelExport: () => void
  /** Reveal the most recently completed export in the file manager. */
  revealLastExport: () => Promise<boolean>
  onExportProgress: (callback: (progress: ExportProgress) => void) => () => void
  onExportComplete: (callback: (outputPath: string) => void) => () => void
  onExportError: (callback: (error: string) => void) => () => void
  onOpenFile: (callback: (filePaths: string[]) => void) => () => void
  rendererReady: () => void
  setWindowTheme: (theme: WindowThemePreference) => void
  onAppCloseRequest: (callback: () => Promise<AppCloseDecision>) => () => void
}

const api: ElectronAPI = {
  ...agentApi,
  ...transcriptApi,
  getUpdateState: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_GET_STATE),
  setUpdateAutoCheck: (enabled) => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_SET_AUTO_CHECK, enabled),
  selectUpdateDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_SELECT_DIRECTORY),
  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CHECK),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_DOWNLOAD),
  cancelUpdateDownload: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_CANCEL_DOWNLOAD),
  installUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.UPDATE_INSTALL),
  onUpdateState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState): void => callback(state)
    ipcRenderer.on(IPC_CHANNELS.UPDATE_STATE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.UPDATE_STATE, handler)
  },
  openFile: () => ipcRenderer.invoke(IPC_CHANNELS.SHOW_OPEN_DIALOG),
  openFiles: () => ipcRenderer.invoke(IPC_CHANNELS.SHOW_OPEN_DIALOG_MULTI),
  resolveDroppedFiles: (files) => {
    const paths = files.slice(0, 200).map((file) => webUtils.getPathForFile(file)).filter(Boolean)
    return ipcRenderer.invoke(IPC_CHANNELS.AUTHORIZE_DROPPED_FILES, paths)
  },

  getMediaInfo: (filePath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.GET_MEDIA_INFO, filePath),

  preparePlayback: (filePath: string, mode) =>
    ipcRenderer.invoke(IPC_CHANNELS.PREPARE_PLAYBACK, filePath, mode),

  prepareAudioPitch: (filePath: string, pitchPercent: number) =>
    ipcRenderer.invoke(
      IPC_CHANNELS.PREPARE_AUDIO_PITCH,
      filePath,
      Math.round(pitchPercent * 100) / 100
    ),

  getTimelinePreview: (filePath: string, options: TimelinePreviewOptions) =>
    ipcRenderer.invoke(IPC_CHANNELS.GET_TIMELINE_PREVIEW, filePath, options),

  showProjectSaveDialog: (defaultName: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_SHOW_SAVE_DIALOG, defaultName),

  showProjectOpenDialog: () =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_SHOW_OPEN_DIALOG),

  saveProjectFile: (filePath: string, data: ProjectData) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_SAVE, { filePath, data }),

  openProjectFile: (filePath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_OPEN, filePath),

  getRecentProjects: () =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_GET_RECENTS),

  removeRecentProject: (filePath: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_REMOVE_RECENT, filePath),

  saveAutosave: (data: ProjectData) =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_SAVE_AUTOSAVE, data),

  getAutosave: () =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_GET_AUTOSAVE),

  clearAutosave: () =>
    ipcRenderer.invoke(IPC_CHANNELS.PROJECT_CLEAR_AUTOSAVE),

  getCacheStats: () => ipcRenderer.invoke(IPC_CHANNELS.CACHE_GET_STATS),
  clearMediaCaches: () => ipcRenderer.invoke(IPC_CHANNELS.CACHE_CLEAR),

  showSaveDialog: (defaultName: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHOW_SAVE_DIALOG, defaultName),

  exportBatch: (payload) => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_BATCH, payload),
  onBatchItem: callback => {
    const listener = (_event: unknown, index: number) => callback(index)
    ipcRenderer.on(IPC_CHANNELS.EXPORT_BATCH_ITEM, listener)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EXPORT_BATCH_ITEM, listener)
  },
  startExport: (payload) =>
    ipcRenderer.invoke(IPC_CHANNELS.EXPORT_START, payload),

  cancelExport: () =>
    ipcRenderer.send(IPC_CHANNELS.EXPORT_CANCEL),

  revealLastExport: () => ipcRenderer.invoke(IPC_CHANNELS.EXPORT_REVEAL_LAST),

  onExportProgress: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ExportProgress): void => {
      callback(progress)
    }
    ipcRenderer.on(IPC_CHANNELS.EXPORT_PROGRESS, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EXPORT_PROGRESS, handler)
  },

  onExportComplete: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, outputPath: string): void => {
      callback(outputPath)
    }
    ipcRenderer.on(IPC_CHANNELS.EXPORT_COMPLETE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EXPORT_COMPLETE, handler)
  },

  onExportError: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, error: string): void => {
      callback(error)
    }
    ipcRenderer.on(IPC_CHANNELS.EXPORT_ERROR, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.EXPORT_ERROR, handler)
  },

  onOpenFile: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, filePaths: string[]): void => {
      callback(filePaths)
    }
    ipcRenderer.on(IPC_CHANNELS.OPEN_FILE, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.OPEN_FILE, handler)
  },

  rendererReady: () => ipcRenderer.send(IPC_CHANNELS.RENDERER_READY),

  setWindowTheme: (theme) => ipcRenderer.send(IPC_CHANNELS.APP_SET_WINDOW_THEME, theme),

  onAppCloseRequest: (callback) => {
    const handler = async (): Promise<void> => {
      let decision: AppCloseDecision = 'cancel'
      try {
        decision = await callback()
      } finally {
        ipcRenderer.send(IPC_CHANNELS.APP_CLOSE_RESPONSE, decision)
      }
    }
    ipcRenderer.on(IPC_CHANNELS.APP_CLOSE_REQUEST, handler)
    return () => ipcRenderer.removeListener(IPC_CHANNELS.APP_CLOSE_REQUEST, handler)
  }
}

contextBridge.exposeInMainWorld('api', api)
