// ============================================================
// useExport — 封装导出流程
// ============================================================

import { useEffect, useCallback, useRef, useState } from 'react'
import { commitProjectDrafts } from '../stores/project-drafts'
import type { ExportBatchResult } from '@shared/export-batch'
import { useProjectStore } from '../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import type {
  ExportCustomOptions, ExportPipeline, ExportAcceleration,
  ExportOptions,
  ResolutionPreset,
  QualityPreset,
  ExportFormat,
  GifLoopMode,
  SubtitleExportMode
} from '../../../shared/types'
import { getClipTimelineRange } from '../../../shared/timeline-utils'
import { sliceAndShiftSubtitles } from '../../../shared/subtitle-utils'
import { translate } from '../contexts/preferences'

export function pipelineNote(reason: ExportPipeline['reason']): string {
  switch (reason) {
    case 'unavailable': return translate('未检测到可用硬件编码器，使用软件编码', 'No usable hardware encoder. Using software encoding.')
    case 'software-requested': return translate('已选择软件编码', 'Software encoding selected.')
    case 'decode-retry': return translate('硬件解码路径失败，改用 CPU 解码并保留硬件编码', 'Hardware decode path failed. Switched to CPU decoding with hardware encoding.')
    case 'encoder-retry': return translate('硬件导出失败，已回退到软件编码', 'Hardware export failed. Switched to software encoding.')
    default: return ''
  }
}

export type ExportScope =
  | { mode: 'batch'; ranges: { startTime: number; endTime: number }[] }
  | { mode: 'timeline' }
  | { mode: 'selection' }
  | { mode: 'range'; startTime: number; endTime: number }

interface UseExportOptions {
  /** 导出成功后的回调（用于关闭弹窗等） */
  onComplete?: () => void
}

function isAnimatedImageFormat(format: ExportFormat): boolean {
  return format === 'gif' || format === 'webp'
}

export function useExport(opts?: UseExportOptions) {
  const {
    mediaInfo,
    operations,
    clips,
    selectedClipIds,
    operationsByClip,
    transitions,
    audioFades,
    subtitles,
    subtitleStyle,
    projectSettings,
    exporting,
    exportProgress,
    setExporting,
    setExportProgress,
    showToast
  } = useProjectStore(useShallow((state) => ({
    mediaInfo: state.mediaInfo,
    operations: state.operations,
    clips: state.clips,
    selectedClipIds: state.selectedClipIds,
    operationsByClip: state.operationsByClip,
    transitions: state.transitions,
    audioFades: state.audioFades,
    subtitles: state.subtitles,
    subtitleStyle: state.subtitleStyle,
    projectSettings: state.projectSettings,
    exporting: state.exporting,
    exportProgress: state.exportProgress,
    setExporting: state.setExporting,
    setExportProgress: state.setExportProgress,
    showToast: state.showToast
  })))

  // Use ref so the IPC listener always sees the latest callback
  const onCompleteRef = useRef(opts?.onComplete)
  onCompleteRef.current = opts?.onComplete
  const activeJobRef = useRef<{ canceled: boolean; started: boolean; errorSeen: boolean; outputPath?: string; pipeline?: ExportPipeline } | null>(null)
  const completionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const batch = useRef({ index: 0, count: 0 })
  const [batchResult, setBatchResult] = useState<ExportBatchResult>()
  const [batchNumber, setBatchNumber] = useState(0)

  // Listen for export events from main process
  useEffect(() => {
    const unsubscribeBatch = window.api.onBatchItem?.(index => {
      if (!batch.current.count) return
      batch.current.index = index
      setBatchNumber(index + 1)
    })
    const unsubProgress = window.api.onExportProgress((progress) => {
      const { index, count } = batch.current
      if (activeJobRef.current && !activeJobRef.current.canceled) setExportProgress(count ? {
        ...progress, percent: (index * 100 + progress.percent) / count, eta: ''
      } : progress)
    })
    const unsubComplete = window.api.onExportComplete((outputPath, pipeline) => {
      const job = activeJobRef.current
      if (job && !job.canceled) { job.outputPath = outputPath; job.pipeline = pipeline }
    })
    const unsubError = window.api.onExportError((error) => {
      const job = activeJobRef.current
      if (!job || job.canceled || job.errorSeen || batch.current.count) return
      job.errorSeen = true
      showToast(translate(`导出失败：${error}`, `Export failed: ${error}`), 'error')
    })

    return () => {
      unsubscribeBatch?.()
      unsubProgress()
      unsubComplete()
      unsubError()
      if (completionTimerRef.current) {
        clearTimeout(completionTimerRef.current)
        completionTimerRef.current = null
      }
    }
  }, [setExporting, setExportProgress, showToast])

  const startExport = useCallback(
    async (
      resolution: ResolutionPreset,
      quality: QualityPreset,
      format: ExportFormat,
      gifLoop: GifLoopMode = 'infinite',
      scope: ExportScope = { mode: 'timeline' },
      customOptions?: ExportCustomOptions,
      subtitleMode?: SubtitleExportMode,
      targetSizeMB?: number,
      acceleration?: ExportAcceleration
    ): Promise<boolean> => {
      if ((!mediaInfo && !clips.length && !useProjectStore.getState().subtitles.length) ||
          activeJobRef.current || useProjectStore.getState().exporting) return false
      if (completionTimerRef.current) {
        clearTimeout(completionTimerRef.current)
        completionTimerRef.current = null
      }

      if (!commitProjectDrafts()) return false
      setBatchResult(undefined)
      let exportClips = clips
      let exportOpsByClip = operationsByClip
      let exportTransitions = transitions
      let exportAudioFades = audioFades
      let exportSubtitles = useProjectStore.getState().subtitles
      let range: ExportOptions['range'] | undefined
      if (scope.mode === 'selection') {
        const selected = new Set(selectedClipIds)
        exportClips = clips.filter((clip) => selected.has(clip.id))
        if (exportClips.length === 0) {
          showToast(translate('请先选择要导出的片段', 'Select clips to export first'), 'info')
          return false
        }
        const ranges = exportClips.map((clip) => getClipTimelineRange(clip, operationsByClip))
        const minStart = Math.min(...ranges.map(range => range.start))
        exportSubtitles = sliceAndShiftSubtitles(exportSubtitles.filter(cue => !cue.clipId || selected.has(cue.clipId)), {
          startTime: minStart, endTime: Math.max(...ranges.map(range => range.end))
        })
        exportClips = exportClips.map((clip) => ({
          ...clip,
          startTime: Math.max(0, clip.startTime - minStart)
        }))
        exportOpsByClip = Object.fromEntries(
          exportClips.map((clip) => [clip.id, operationsByClip[clip.id] || []])
        )
        exportTransitions = transitions.filter(
          (transition) => selected.has(transition.leftClipId) && selected.has(transition.rightClipId)
        )
        exportAudioFades = audioFades.filter((fade) => selected.has(fade.clipId))
      } else if (scope.mode === 'range') {
        const startTime = scope.startTime
        const endTime = scope.endTime
        if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime < 0 || endTime > useProjectStore.getState().timelineDuration || endTime - startTime <= 0.001) {
          showToast(translate('请选择时间线内有效的起止时间', 'Choose a valid start and end within the timeline'), 'info')
          return false
        }
        range = { startTime, endTime }
      }

      const job = { canceled: false, started: false, errorSeen: false, outputPath: undefined as string | undefined, pipeline: undefined as ExportPipeline | undefined }
      activeJobRef.current = job
      setExporting(true)
      setExportProgress(null)
      try {
        if (scope.mode === 'batch') {
          batch.current = { index: 0, count: scope.ranges.length }
          setBatchNumber(0)
          job.started = true
          const result = await window.api.exportBatch({
            project: useProjectStore.getState().buildProjectData(), ranges: scope.ranges,
            settings: { format, resolution, quality, acceleration, targetSizeMB, subtitleMode,
              customOptions: quality === 'custom' ? customOptions : undefined,
              gifLoop: isAnimatedImageFormat(format) ? gifLoop : undefined }
          })
          setBatchResult(result)
          const done = result.files.filter(f => f.bytes).length
          if (result.canceled || job.canceled) return false
          const total = scope.ranges.length
          showToast(translate(`已导出 ${done}/${total} 个文件`, `Exported ${done}/${total} files`),
            done === total ? 'success' : 'error', done ? {
              label: translate('打开所在文件夹', 'Show in folder'), onSelect: () => { void window.api.revealLastExport() }
            } : undefined)
          if (done === total) onCompleteRef.current?.()
          return done === total
        }
        const baseName = (mediaInfo?.filePath || 'zclip_timeline').split(/[\\/]/).pop() || 'output'
        const nameWithoutExt = baseName.replace(/\.[^.]+$/, '')
        const outputPath = await window.api.showSaveDialog(`${nameWithoutExt}_edited.${format}`)
        if (!outputPath || job.canceled) return false
        const exportOptions: ExportOptions = {
          format, resolution, quality, acceleration, subtitleMode, targetSizeMB,
          customOptions: quality === 'custom' ? customOptions : undefined,
          outputPath, range, projectSettings,
          gifLoop: isAnimatedImageFormat(format) ? gifLoop : undefined
        }
        job.started = true
        const result = await window.api.startExport({
          mediaInfo: mediaInfo ?? undefined, operations, clips: exportClips,
          otherSourcePaths: scope.mode === 'selection' ? [...new Set(clips.filter(c => !selectedClipIds.includes(c.id)).map(c => c.filePath))] : undefined,
          operationsByClip: exportOpsByClip, transitions: exportTransitions,
          audioFades: exportAudioFades, subtitles: exportSubtitles, subtitleStyle, exportOptions
        })
        if (job.canceled) return false
        if (!result.success) throw new Error(result.error || translate('未知错误', 'Unknown error'))
        setExportProgress({ percent: 100, currentTime: 0, speed: '', eta: '', pipeline: job.pipeline })
        const exportedName = (job.outputPath || outputPath).split(/[\\/]/).pop()
        showToast(translate(`导出完成：${exportedName}`, `Export complete: ${exportedName}`), 'success', {
          label: translate('打开所在文件夹', 'Show in folder'),
          onSelect: () => { void window.api.revealLastExport?.() }
        })
        completionTimerRef.current = setTimeout(() => {
          completionTimerRef.current = null
          onCompleteRef.current?.()
        }, 600)
        return true
      } catch (error) {
        if (!job.canceled && !job.errorSeen) {
          const detail = error instanceof Error ? error.message : translate('未知错误', 'Unknown error')
          showToast(translate(`导出失败：${detail}`, `Export failed: ${detail}`), 'error')
        }
        return false
      } finally {
        batch.current = { index: 0, count: 0 }
        activeJobRef.current = null
        setExporting(false)
        if (!completionTimerRef.current) setExportProgress(null)
      }
    },
    [
      mediaInfo,
      operations,
      clips,
      selectedClipIds,
      operationsByClip,
      transitions,
      audioFades,
      subtitles,
      subtitleStyle,
      projectSettings,
      setExporting,
      setExportProgress,
      showToast
    ]
  )

  const cancelExport = useCallback(() => {
    if (completionTimerRef.current) {
      clearTimeout(completionTimerRef.current)
      completionTimerRef.current = null
    }
    const job = activeJobRef.current
    if (!job || job.canceled) return
    job.canceled = true
    try {
      if (job.started) window.api.cancelExport()
      showToast(translate('正在取消导出', 'Canceling export'), 'info')
    } catch (error) {
      job.canceled = false
      showToast(error instanceof Error ? error.message : translate('取消失败', 'Could not cancel export'), 'error')
    }
    // Keep the export lock until the native job has finished cleaning up.
  }, [setExporting, setExportProgress, showToast])

  return { startExport, cancelExport, exporting, exportProgress, batchResult, batchNumber }
}
