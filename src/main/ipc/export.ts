import { nativeText } from '../application-menu'
export { authorizeExportSources } from '../services/export-validation'
// ============================================================
// IPC Handlers — 导出相关
// ============================================================

import { ipcMain, dialog, shell, BrowserWindow } from 'electron'
import fs from 'fs/promises'
import path from 'node:path'
import { type ExportBatchRequest, validBatchRanges } from '../../shared/export-batch'
import { getTimelineDuration } from '../../shared/timeline-utils'
import { isProjectData } from '../../shared/project-validation'
import { runExportBatch } from '../services/export-batch'
import { IPC_CHANNELS } from '../../shared/types'
import type {
  AudioFadeSegment,
  MediaInfo,
  MediaOperation,
  ExportOptions,
  SubtitleCue,
  SubtitleStyle,
  TimelineClip,
  TimelineTransition
} from '../../shared/types'
import { startExport, startTimelineExport } from '../services/export-service'
import { assertNonEmptyString, assertPlainObject, assertTrustedIpcEvent } from '../security/ipc-security'
import {
  isAudioFadeSegment,
  isMediaInfo,
  isMediaOperation,
  isSubtitleCueList,
  isSubtitleStyle,
  isTimelineClip,
  isTimelineTransition
} from '../../shared/project-validation'
import { normalizeTimelineTransitions } from '../../shared/transition-utils'
import { authorizeExportSources, validateExportOptions } from '../services/export-validation'
import {
  consumeFileCapability,
  grantFileCapability,
  hasFileCapability
} from '../security/file-capabilities'

// Only a path this process wrote itself can be revealed; the renderer never supplies one.
let lastExportOutputPath: string | null = null

export function registerExportHandlers(): void {
  let current: AbortController | undefined
  ipcMain.handle(IPC_CHANNELS.EXPORT_BATCH, async (event, request: ExportBatchRequest) => {
    assertTrustedIpcEvent(event)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || current) throw new Error('导出窗口不可用或已有任务正在运行')
    const { project, settings, ranges } = request
    if (!isProjectData(project) || (!project.clips.length && !project.subtitles?.length) ||
      !validBatchRanges(ranges, getTimelineDuration(project.clips, project.operationsByClip, project.subtitles))) {
      throw new Error('批量导出范围或项目无效')
    }
    validateExportOptions({ ...settings, outputPath: '01.' + settings.format })
    const task = current = new AbortController()
    const abort = () => task.abort()
    win.once('closed', abort)
    try {
      const dest = await dialog.showOpenDialog(win, { title: nativeText('选择批量导出目录', 'Select batch output folder'), properties: ['openDirectory', 'createDirectory'] })
      if (dest.canceled || !dest.filePaths[0] || task.signal.aborted) return { canceled: true, files: [] }
      const directory = await fs.mkdtemp(path.join(dest.filePaths[0], 'zClip-'))
      const jobs = ranges.map((range, i) => ({ ...settings, range, projectSettings: project.projectSettings,
        outputPath: path.join(directory, String(i + 1).padStart(3, '0') + '.' + settings.format) }))
      const result = await runExportBatch(project, jobs, win, task.signal, index => {
        if (!win.isDestroyed()) win.webContents.send(IPC_CHANNELS.EXPORT_BATCH_ITEM, index)
      })
      const last = result.files.filter(f => f.bytes).pop()
      if (last) lastExportOutputPath = last.outputPath
      return result
    } finally {
      win.removeListener('closed', abort)
      current = undefined
    }
  })
  // Show save dialog
  ipcMain.handle(IPC_CHANNELS.SHOW_SAVE_DIALOG, async (event, defaultName: string) => {
    assertTrustedIpcEvent(event)
    assertNonEmptyString(defaultName, 'defaultName', 255)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return null

    const result = await dialog.showSaveDialog(win, {
      defaultPath: defaultName,
      filters: [
        { name: nativeText('视频文件', 'Video files'), extensions: ['mp4', 'mov', 'mkv', 'webm', 'gif', 'webp'] },
        { name: nativeText('音频文件', 'Audio files'), extensions: ['mp3', 'wav', 'flac', 'aac', 'opus'] },
        { name: nativeText('所有文件', 'All files'), extensions: ['*'] }
      ]
    })

    if (result.canceled || !result.filePath) return null
    grantFileCapability('export-write', result.filePath)
    return result.filePath
  })

  // Start export
  ipcMain.handle(
    IPC_CHANNELS.EXPORT_START,
    async (
      event,
      payload: {
        mediaInfo?: MediaInfo
        operations?: MediaOperation[]
        otherSourcePaths?: string[]
        clips?: TimelineClip[]
        operationsByClip?: Record<string, MediaOperation[]>
        transitions?: TimelineTransition[]
        audioFades?: AudioFadeSegment[]
        subtitles?: SubtitleCue[]
        subtitleStyle?: SubtitleStyle
        exportOptions: ExportOptions
      }
    ) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      if (!win) return { success: false, error: 'No window found' }

      if (current) return { success: false, error: '已有导出任务正在运行' }
      const task = current = new AbortController()
      try {
        assertTrustedIpcEvent(event)
        assertPlainObject(payload, 'payload')
        assertPlainObject(payload.exportOptions, 'exportOptions')
        assertNonEmptyString(payload.exportOptions.outputPath, 'outputPath')
        validateExportOptions(payload.exportOptions)
        if (payload.subtitles !== undefined && !isSubtitleCueList(payload.subtitles)) throw new Error('字幕数据无效')
        if (payload.subtitleStyle !== undefined && !isSubtitleStyle(payload.subtitleStyle)) throw new Error('字幕样式无效')
        if (!hasFileCapability('export-write', payload.exportOptions.outputPath)) {
          throw new Error('导出路径未授权，请重新选择保存位置')
        }
        if (payload.clips && (!Array.isArray(payload.clips) || payload.clips.length > 10_000 || !payload.clips.every(isTimelineClip))) {
          throw new Error('时间线片段数据无效')
        }
        if (payload.operations && (!Array.isArray(payload.operations) || payload.operations.length > 100 || !payload.operations.every(isMediaOperation))) {
          throw new Error('媒体操作数据无效')
        }
        if (payload.clips && (payload.clips.length || payload.subtitles?.length) && payload.operationsByClip) {
          assertPlainObject(payload.operationsByClip, 'operationsByClip')
          const clipIds = new Set(payload.clips.map((clip) => clip.id))
          for (const [clipId, operations] of Object.entries(payload.operationsByClip)) {
            if (!clipIds.has(clipId) || !Array.isArray(operations) || operations.length > 100 || !operations.every(isMediaOperation)) {
              throw new Error('片段操作数据无效')
            }
          }
          if (!Array.isArray(payload.transitions || []) || (payload.transitions || []).length > 10_000 || !(payload.transitions || []).every(isTimelineTransition)) {
            throw new Error('转场数据无效')
          }
          if (!Array.isArray(payload.audioFades || []) || (payload.audioFades || []).length > 20_000 || !(payload.audioFades || []).every(isAudioFadeSegment)) {
            throw new Error('音频淡化数据无效')
          }
          if ((payload.transitions || []).some((item) => !clipIds.has(item.leftClipId) || !clipIds.has(item.rightClipId)) ||
              (payload.audioFades || []).some((item) => !clipIds.has(item.clipId))) {
            throw new Error('时间线效果引用了不存在的片段')
          }
          const safeTransitions = normalizeTimelineTransitions(
            payload.transitions || [],
            payload.clips,
            payload.operationsByClip
          )
          await authorizeExportSources(payload.clips.map((clip) => clip.filePath), payload.exportOptions.outputPath, payload.otherSourcePaths)
          if (!consumeFileCapability('export-write', payload.exportOptions.outputPath)) {
            throw new Error('导出路径授权已使用，请重新选择保存位置')
          }
          await startTimelineExport(
            payload.clips,
            payload.operationsByClip,
            payload.exportOptions,
            win,
            safeTransitions,
            payload.audioFades || [],
            payload.subtitles,
            payload.subtitleStyle,
            task.signal
          )
        } else if (payload.mediaInfo && isMediaInfo(payload.mediaInfo) && payload.operations) {
          await authorizeExportSources([payload.mediaInfo.filePath], payload.exportOptions.outputPath, payload.otherSourcePaths)
          if (!consumeFileCapability('export-write', payload.exportOptions.outputPath)) {
            throw new Error('导出路径授权已使用，请重新选择保存位置')
          }
          await startExport(payload.mediaInfo, payload.operations, payload.exportOptions, win, payload.subtitles, payload.subtitleStyle, task.signal)
        } else {
          throw new Error('No export source found')
        }
        if (task.signal.aborted) return { success: false, error: '已取消导出' }
        lastExportOutputPath = payload.exportOptions.outputPath
        return { success: true }
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Export failed'
        }
      } finally {
        current = undefined
      }
    }
  )

  ipcMain.handle(IPC_CHANNELS.EXPORT_REVEAL_LAST, async (event) => {
    assertTrustedIpcEvent(event)
    if (!lastExportOutputPath) return false
    try {
      await fs.access(lastExportOutputPath)
    } catch {
      return false
    }
    shell.showItemInFolder(lastExportOutputPath)
    return true
  })

  // Cancel export
  ipcMain.on(IPC_CHANNELS.EXPORT_CANCEL, (event) => {
    assertTrustedIpcEvent(event)
    // Each render listens to its own signal. A pending directory dialog does not own an MCP render.
    current?.abort()
  })
}
