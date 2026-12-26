import type { TimelineClip, MediaOperation } from '../../../shared/types'
import { normalizeTimelineTransitions } from '../../../shared/transition-utils'
import { translate } from '../contexts/preferences'
import { uid } from '../lib/utils'
import { getMergeSelectionMeta } from './merge-selection'
import { mergedCaptionSources } from './project-captions'
import { commitProjectDrafts } from './project-drafts'
import { appendHistory } from './project-history'
import { clampTimelineTime, createDefaultOperations, getTimelineDuration, setDocumentTitle, takeSnapshot } from './project-store-helpers'
import type { ProjectStore } from './project-store-types'
import { resolveClipOverlaps } from './timeline-overlap'

export function disableEmbeddedAudioForRemovedAudioClips(
  originalClips: TimelineClip[],
  remainingClips: TimelineClip[],
  removedIds: Set<string>
): TimelineClip[] {
  const affectedGroups = new Set(
    originalClips
      .filter((clip) => removedIds.has(clip.id) && clip.track === 'audio' && clip.mediaInfo.hasAudio)
      .map((clip) => clip.groupId)
  )
  if (affectedGroups.size === 0) return remainingClips
  return remainingClips.map((clip) =>
    clip.track === 'video' && affectedGroups.has(clip.groupId) && clip.embeddedAudioEnabled !== false
      ? { ...clip, embeddedAudioEnabled: false }
      : clip
  )
}

export function createProjectMerger(get: () => ProjectStore, set: (patch: Partial<ProjectStore>) => void) {
  let picking = false
  let mergeOutputSequence = 1
  return async () => {
    if (!commitProjectDrafts()) return
    const state = get()
    if (picking || state.merging || state.exporting || state.loading) return
    const mergeSelection = getMergeSelectionMeta(state.clips, state.selectedClipIds)
    if (!mergeSelection.canMerge) {
      get().showToast(mergeSelection.disabledReason || translate('当前选区不可合并', 'The current selection cannot be merged'), 'info')
      return
    }

    const selectedIdSet = new Set(state.selectedClipIds)
    const selectedClips = mergeSelection.selectedClips
      .sort((a, b) => a.startTime - b.startTime)

    const minStart = selectedClips[0]?.startTime ?? 0
    const normalizedClips = selectedClips.map((clip) => ({
      ...clip,
      startTime: Math.max(0, clip.startTime - minStart)
    }))
    const normalizedOpsByClip: Record<string, MediaOperation[]> = {}
    normalizedClips.forEach((clip) => {
      normalizedOpsByClip[clip.id] = state.operationsByClip[clip.id] || createDefaultOperations(clip.duration)
    })

    const hasVideoSelection = normalizedClips.some((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo)
    const hasAudioSelection = normalizedClips.some((clip) => clip.track === 'audio' && clip.mediaInfo.hasAudio)
    if (!hasVideoSelection && !hasAudioSelection) {
      get().showToast(translate('所选片段不包含可合并的音视频流', 'The selected clips do not contain mergeable audio or video streams'), 'error')
      return
    }

    const firstClip = selectedClips[0]
    if (!firstClip) return
    const slashIdx = Math.max(firstClip.filePath.lastIndexOf('/'), firstClip.filePath.lastIndexOf('\\'))
    const baseDir = slashIdx >= 0 ? firstClip.filePath.slice(0, slashIdx) : '.'
    const sep = firstClip.filePath.includes('\\') ? '\\' : '/'
    const outputFormat = hasVideoSelection ? 'mp4' : 'wav'
    const outputName = `zclip_merge_${mergeOutputSequence}`
    const suggestedPath = `${baseDir}${sep}${outputName}.${outputFormat}`
    picking = true
    let outputPath: string | null
    try { outputPath = await window.api.showSaveDialog(suggestedPath) }
    catch (error) { get().showToast(String(error), 'error'); return }
    finally { picking = false }
    if (!outputPath || get().documentId !== state.documentId ||
        state.documentRevision !== get().documentRevision || get().exporting || get().merging) return
    mergeOutputSequence += 1

    set({ exporting: true, exportProgress: null, merging: true })
    try {
      const settings = state.projectSettings
      const firstVideoInProject = state.clips.filter(c => c.track === 'video' && c.mediaInfo.hasVideo)
        .sort((a, b) => a.startTime - b.startTime)[0]
      const projectSettings = settings.canvas.preset === 'source' && firstVideoInProject && !selectedIdSet.has(firstVideoInProject.id)
        ? { ...settings, canvas: { ...settings.canvas, preset: 'custom' as const,
          width: firstVideoInProject.mediaInfo.width, height: firstVideoInProject.mediaInfo.height } }
        : settings
      const exportResult = await window.api.startExport({
        clips: normalizedClips,
        otherSourcePaths: [...new Set(state.clips.filter(c => !selectedIdSet.has(c.id)).map(c => c.filePath))],
        transitions: state.transitions.filter(t => selectedIdSet.has(t.leftClipId) && selectedIdSet.has(t.rightClipId)),
        audioFades: state.audioFades.filter(fade => selectedIdSet.has(fade.clipId)),
        operationsByClip: normalizedOpsByClip,
        exportOptions: {
          format: outputFormat,
          projectSettings,
          // Keep titles and captions as editable layers rather than baking them into the merged video.
          subtitleMode: 'none',
          resolution: 'original',
          quality: 'high',
          outputPath
        }
      })
      if (!exportResult.success) {
        throw new Error(exportResult.error || translate('合并导出失败', 'Merge export failed'))
      }

      const infoResult = await window.api.getMediaInfo(outputPath)
      if (!infoResult.success || !infoResult.data) {
        throw new Error(infoResult.error || translate('无法读取合并后的媒体信息', 'Could not read the merged media information'))
      }
      const mergedInfo = infoResult.data

      const latest = get()
      if (latest.documentId !== state.documentId) return
      const unchangedSelection =
        latest.documentRevision === state.documentRevision &&
        latest.selectedClipIds.length === state.selectedClipIds.length &&
        latest.selectedClipIds.every((id) => selectedIdSet.has(id))
      if (!unchangedSelection) {
        get().showToast(translate('合并期间选区已变化，结果文件已生成但未自动替换', 'The selection changed during the merge. The result was created but not inserted automatically.'), 'info')
        return
      }

      const historyPast = appendHistory(latest.historyPast, takeSnapshot(latest))
      const firstVideo = selectedClips.find((clip) => clip.track === 'video')
      const firstAudio = selectedClips.find((clip) => clip.track === 'audio')
      const mergedGroupId = uid()
      const createdClips: TimelineClip[] = []

      if (hasVideoSelection && mergedInfo.hasVideo && firstVideo) {
        createdClips.push({
          id: uid(),
          groupId: mergedGroupId,
          filePath: outputPath,
          startTime: minStart,
          duration: mergedInfo.duration,
          trimBoundStart: 0,
          trimBoundEnd: mergedInfo.duration,
          track: 'video',
          trackIndex: firstVideo.trackIndex,
          embeddedAudioEnabled: !(hasAudioSelection && mergedInfo.hasAudio && firstAudio),
          mediaInfo: mergedInfo
        })
      }
      if (hasAudioSelection && mergedInfo.hasAudio && firstAudio) {
        createdClips.push({
          id: uid(),
          groupId: mergedGroupId,
          filePath: outputPath,
          startTime: minStart,
          duration: mergedInfo.duration,
          trimBoundStart: 0,
          trimBoundEnd: mergedInfo.duration,
          track: 'audio',
          trackIndex: firstAudio.trackIndex,
          mediaInfo: mergedInfo
        })
      }

      if (createdClips.length === 0 || (hasVideoSelection && !mergedInfo.hasVideo) || (hasAudioSelection && !mergedInfo.hasAudio)) {
        throw new Error(translate('合并输出未包含可用的音视频流', 'The merged output contains no usable audio or video streams'))
      }

      const newOpsByClip = { ...latest.operationsByClip }
      selectedIdSet.forEach((id) => {
        delete newOpsByClip[id]
      })
      createdClips.forEach((clip) => {
        newOpsByClip[clip.id] = createDefaultOperations(clip.duration)
      })

      const remainingClips = disableEmbeddedAudioForRemovedAudioClips(
        latest.clips,
        latest.clips.filter((clip) => !selectedIdSet.has(clip.id)),
        selectedIdSet
      )
      const linkedGroups = { ...latest.linkedGroups, [mergedGroupId]: true }
      const resolvedClips = resolveClipOverlaps(
        [...remainingClips, ...createdClips],
        newOpsByClip,
        new Set(createdClips.map((clip) => clip.id)),
        linkedGroups
      )
      const nextSelectedClipId =
        createdClips.find((clip) => clip.track === 'video')?.id ||
        createdClips[0]?.id ||
        null
      const selectedClip = nextSelectedClipId
        ? resolvedClips.find((clip) => clip.id === nextSelectedClipId) || null
        : null
      const nextTimelineDuration = getTimelineDuration(resolvedClips, newOpsByClip)
      const nextCurrentTime = selectedClip
        ? clampTimelineTime(selectedClip.startTime, nextTimelineDuration)
        : clampTimelineTime(latest.currentTime, nextTimelineDuration)

      const mergedVideo = createdClips.find(c => c.track === 'video')
      const outerTransitions = latest.transitions.filter(t =>
        !(selectedIdSet.has(t.leftClipId) && selectedIdSet.has(t.rightClipId)))
        .map(t => ({
          ...t,
          leftClipId: selectedIdSet.has(t.leftClipId) && mergedVideo ? mergedVideo.id : t.leftClipId,
          rightClipId: selectedIdSet.has(t.rightClipId) && mergedVideo ? mergedVideo.id : t.rightClipId
        }))
      const transitions = normalizeTimelineTransitions(outerTransitions, resolvedClips, newOpsByClip)
      set({
        clips: resolvedClips,
        boundSubtitleSources: mergedCaptionSources(latest, selectedIdSet, createdClips, minStart),
        transitions,
        audioFades: latest.audioFades.filter((item) => !selectedIdSet.has(item.clipId)),
        operationsByClip: newOpsByClip,
        selectedTransitionId: null,
        selectedClipId: nextSelectedClipId,
        selectedClipIds: nextSelectedClipId ? [nextSelectedClipId] : [],
        lastSelectedClipId: nextSelectedClipId,
        operations: selectedClip ? (newOpsByClip[selectedClip.id] || []) : [],
        sourceFile: selectedClip?.filePath ?? null,
        mediaInfo: selectedClip?.mediaInfo ?? null,
        duration: selectedClip?.duration ?? 0,
        timelineDuration: nextTimelineDuration,
        currentTime: nextCurrentTime,
        linkedGroups,
        historyPast,
        historyFuture: []
      })
      setDocumentTitle(selectedClip?.filePath ?? null, resolvedClips.length)
      if (transitions.length !== outerTransitions.length) {
        get().showToast(translate('合并完成，无法保留的边界转场已移除（可撤销）',
          'Merged. Incompatible boundary transitions removed (undo available).'), 'info')
      } else get().showToast(translate('合并完成', 'Merge complete'), 'success')
    } catch (error) {
      const message = error instanceof Error ? error.message : translate('片段合并失败', 'Clip merge failed')
      get().showToast(translate(`片段合并失败：${message}`, `Clip merge failed: ${message}`), 'error')
    } finally {
      if (get().documentId === state.documentId) set({ exporting: false, exportProgress: null, merging: false })
    }
  }
}
