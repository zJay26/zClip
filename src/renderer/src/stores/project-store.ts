import { activeCrop, cropFits, fullFrame } from '@shared/crop'
import { remapUnboundCaptions } from './project-captions'
import { refreshPlaybackProxies } from '../lib/playback-proxy'
// ============================================================
// Zustand Store — 项目状态管理
// 单一 store 覆盖项目、播放、操作、导出所有状态
// ============================================================

import { create } from 'zustand'
import type {
  CropParams,
  AudioFadeKind,
  AudioFadeSegment,
  MediaInfo,
  MediaOperation,
  TrimParams,
  SpeedParams,
  VolumeParams,
  FadeParams,
  ProjectData,
  ProjectSettings,
  TimelineClip,
  TimelineTransition,
  TransitionEffectType
} from '../../../shared/types'
import {
  getClipTimelineRange,
  getSpeedRate,
  timelineTimeToMediaTime
} from '../../../shared/timeline-utils'
import {
  MIN_TRANSITION_SIDE_DURATION,
  findTransitionCut,
  getEligibleTransitionCuts,
  normalizeTimelineTransitions
} from '../../../shared/transition-utils'
import type {
  NormalizeTimelineTransitionOptions,
  TransitionCut
} from '../../../shared/transition-utils'
import {
  clampOperationPatch, isAudioFadeSegment, isMediaOperation, isSubtitleCue, isSubtitleCueList,
  isSubtitleStyle, isTimelineTransition, MAX_SUBTITLE_CUES
} from '../../../shared/project-validation'
import { DEFAULT_SUBTITLE_STYLE, sortSubtitles } from '../../../shared/subtitle-utils'
import type { HistoryEditOptions, ProjectSnapshot, ProjectStore } from './project-store-types'
import { appendHistory, HISTORY_LIMIT, snapshotsEqual } from './project-history'
import {
  applySnapshot,
  buildProjectData,
  clampTimelineTime,
  createDefaultOperations,
  createDefaultProjectSettings,
  getClipTrimBounds,
  getClipTrimValues,
  getLinkedAudioClipId,
  getOrderedClips,
  getSelectedClip,
  getTimelineDuration,
  setDocumentTitle,
  takeSnapshot
} from './project-store-helpers'
import { getMergeSelectionMeta } from './merge-selection'
import { resolveClipOverlaps } from './timeline-overlap'
import { createProjectSaver } from './project-saver'
import { findEmptyIntervals, createGapTimeMapper } from './timeline-editing'
import { uid } from '../lib/utils'
import { preparePlayback } from '../lib/playback-proxy'
import { commitProjectDrafts } from './project-drafts'
import { createProjectMerger, disableEmbeddedAudioForRemovedAudioClips } from './project-merge'
import { applyPlaybackResult, createProjectLoader, mapWithConcurrency } from './project-loading'
import {
  canBindCue, restoreCaptions, sourcesForEdits, splitCaptionSources, withCaptionChanges
} from './project-captions'
import { translate } from '../contexts/preferences'

function historyPastForEdit(
  state: ProjectStore,
  options?: HistoryEditOptions
): ProjectSnapshot[] {
  return options?.recordHistory === false
    ? state.historyPast
    : appendHistory(state.historyPast, takeSnapshot(state))
}

function historyForEdit(state: ProjectStore, options?: HistoryEditOptions) {
  return {
    historyPast: historyPastForEdit(state, options),
    historyFuture: options?.recordHistory === false ? state.historyFuture : []
  }
}

const MIN_EFFECT_DURATION = 0.08
const DEFAULT_TRANSITION_DURATION = 1
const DEFAULT_AUDIO_FADE_DURATION = 1
const MAX_TRANSITION_DROP_DISTANCE = 2

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(value, max))
}

function getClipRangeById(
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>,
  clipId: string
) {
  const clip = clips.find((item) => item.id === clipId)
  if (!clip) return null
  return { clip, range: getClipTimelineRange(clip, operationsByClip) }
}

function normalizeTransitions(
  transitions: TimelineTransition[] | undefined,
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>,
  options?: NormalizeTimelineTransitionOptions
): TimelineTransition[] {
  return normalizeTimelineTransitions(transitions, clips, operationsByClip, options)
}

function getAudioFadeBounds(
  fade: AudioFadeSegment,
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>
): { duration: number } | null {
  const target = getClipRangeById(clips, operationsByClip, fade.clipId)
  if (!target || !target.clip.mediaInfo.hasAudio) return null
  return { duration: Math.max(0, target.range.visibleDuration) }
}

function clampAudioFade(
  fade: AudioFadeSegment,
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>
): AudioFadeSegment | null {
  const bounds = getAudioFadeBounds(fade, clips, operationsByClip)
  if (!bounds || bounds.duration <= MIN_EFFECT_DURATION) return null
  let startOffset = clampNumber(fade.startOffset, 0, Math.max(0, bounds.duration - MIN_EFFECT_DURATION))
  let endOffset = clampNumber(fade.endOffset, startOffset + MIN_EFFECT_DURATION, bounds.duration)
  if (fade.kind === 'in') {
    endOffset = Math.min(endOffset, bounds.duration)
  } else {
    startOffset = Math.max(0, startOffset)
  }
  if (endOffset - startOffset < MIN_EFFECT_DURATION) return null
  return { ...fade, startOffset, endOffset }
}

function normalizeAudioFades(
  audioFades: AudioFadeSegment[] | undefined,
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>
): AudioFadeSegment[] {
  const next: AudioFadeSegment[] = []
  const seen = new Set<string>()
  ;(audioFades || []).forEach((fade) => {
    const clamped = clampAudioFade(fade, clips, operationsByClip)
    if (!clamped) return
    const key = `${clamped.clipId}:${clamped.kind}`
    if (seen.has(key)) return
    seen.add(key)
    next.push(clamped)
  })
  return next
}

function findTransitionPair(
  clips: TimelineClip[],
  operationsByClip: Record<string, MediaOperation[]>,
  time: number,
  trackIndex: number
): TransitionCut | null {
  let best: TransitionCut | null = null
  let bestDistance = Infinity
  for (const cut of getEligibleTransitionCuts(clips, operationsByClip, trackIndex)) {
    const distance = Math.abs(time - cut.boundary)
    if (distance > MAX_TRANSITION_DROP_DISTANCE || distance >= bestDistance) continue
    best = cut
    bestDistance = distance
  }
  return best
}

function makeDefaultTransition(
  type: TransitionEffectType,
  cut: TransitionCut,
  duration = DEFAULT_TRANSITION_DURATION
): TimelineTransition {
  const halfDuration = Math.max(
    MIN_TRANSITION_SIDE_DURATION,
    Math.min(
      duration / 2, 3600,
      cut.boundary - cut.leftRange.start,
      cut.rightRange.end - cut.boundary
    )
  )
  return {
    id: uid(),
    type,
    leftClipId: cut.left.id,
    rightClipId: cut.right.id,
    startOffset: -halfDuration,
    endOffset: halfDuration
  }
}

function makeDefaultAudioFade(
  kind: AudioFadeKind,
  clip: TimelineClip,
  operationsByClip: Record<string, MediaOperation[]>,
  requestedDuration?: number
): AudioFadeSegment {
  const range = getClipTimelineRange(clip, operationsByClip)
  const duration = Math.max(MIN_EFFECT_DURATION, range.visibleDuration)
  const fadeDuration = clampNumber(requestedDuration ?? Math.min(DEFAULT_AUDIO_FADE_DURATION, duration / 2), MIN_EFFECT_DURATION, duration)
  return {
    id: uid(),
    clipId: clip.id,
    kind,
    startOffset: kind === 'in' ? 0 : Math.max(0, duration - fadeDuration),
    endOffset: kind === 'in' ? fadeDuration : duration
  }
}

function normalizeProjectSettings(settings?: ProjectSettings): ProjectSettings {
  const defaults = createDefaultProjectSettings()
  return {
    ...defaults,
    ...(settings || {}),
    frameRate: clampNumber(settings?.frameRate ?? defaults.frameRate ?? 30, 1, 240),
    canvas: {
      ...defaults.canvas,
      ...(settings?.canvas || {}),
      width: clampNumber(Math.round(settings?.canvas?.width ?? defaults.canvas.width), 16, 16384),
      height: clampNumber(Math.round(settings?.canvas?.height ?? defaults.canvas.height), 16, 16384),
      backgroundColor: settings?.canvas?.backgroundColor || defaults.canvas.backgroundColor
    }
  }
}

function normalizeOperationsForClip(
  clip: TimelineClip,
  operations?: MediaOperation[]
): MediaOperation[] {
  const defaults = createDefaultOperations(clip.duration)
  // Keep projects that never use cropping readable in older editors.
  const crop = operations?.find(op => op.type === 'crop')
  if (crop) defaults.push(crop)
  const { min, max } = getClipTrimBounds(clip)
  return defaults.map((defaultOp) => {
    const existing = operations?.find((op) => op.type === defaultOp.type)
    if (existing) return existing
    return defaultOp.type === 'trim'
      ? { ...defaultOp, params: { startTime: min, endTime: max } }
      : defaultOp
  })
}

function normalizeProjectData(data: ProjectData): ProjectData {
  const videoTrackCount = Math.max(1, Math.min(data.videoTrackCount || 2, 16))
  const audioTrackCount = Math.max(1, Math.min(data.audioTrackCount || 2, 16))
  const clips = data.clips.map((clip) => ({
    ...clip,
    trackIndex: Math.max(0, Math.min(clip.trackIndex, (clip.track === 'video' ? videoTrackCount : audioTrackCount) - 1))
  }))
  const operationsByClip: Record<string, MediaOperation[]> = {}
  clips.forEach((clip) => {
    operationsByClip[clip.id] = normalizeOperationsForClip(
      clip,
      data.operationsByClip?.[clip.id]
    )
  })
  return {
    ...data,
    operationsByClip,
    clips,
    transitions: normalizeTransitions(data.transitions, clips, operationsByClip),
    audioFades: normalizeAudioFades(data.audioFades, clips, operationsByClip),
    linkedGroups: data.linkedGroups || {},
    videoTrackCount,
    audioTrackCount,
    projectSettings: normalizeProjectSettings(data.projectSettings)
  }
}

const DOCUMENT_STATE_KEYS: ReadonlyArray<keyof ProjectStore> = [
  'clips', 'operationsByClip', 'transitions', 'audioFades', 'linkedGroups',
  'videoTrackCount', 'audioTrackCount', 'projectSettings', 'subtitles', 'subtitleStyle', 'boundSubtitleSources'
]

export const createProjectStore = () => create<ProjectStore>((baseSet, get) => {
  let pendingHistoryTransaction: {
    snapshot: ProjectSnapshot
    before: ProjectStore
    title: string
  } | null = null
  let toastTimer: ReturnType<typeof setTimeout> | null = null
  let importQueue: Promise<unknown> = Promise.resolve()
  const EMPTY_MEDIA_OPERATIONS = Object.freeze([]) as unknown as MediaOperation[]

  function cancelToastTimer(): void {
    if (!toastTimer) return
    clearTimeout(toastTimer)
    toastTimer = null
  }

  const set = (
    update: Partial<ProjectStore> | ((state: ProjectStore) => Partial<ProjectStore> | ProjectStore)
  ): void => {
    baseSet((state) => {
      const rawPatch = typeof update === 'function' ? update(state) : update
      if (!rawPatch || typeof rawPatch !== 'object' || rawPatch === state) return rawPatch
      let patch = Object.prototype.hasOwnProperty.call(rawPatch, 'transitions') &&
        !Object.prototype.hasOwnProperty.call(rawPatch, 'selectedTransitionId') &&
        state.selectedTransitionId &&
        !(rawPatch.transitions as TimelineTransition[] | undefined)?.some(
          (transition) => transition.id === state.selectedTransitionId
        )
        ? { ...rawPatch, selectedTransitionId: null }
        : rawPatch
      if (state.selectedSubtitleId && (patch.selectedClipId || patch.selectedTransitionId || patch.selectedClipIds?.length)) {
        patch = { ...patch, selectedSubtitleId: null }
      }
      patch = withCaptionChanges(state, patch)
      if (patch.clips && !patch.missingMediaPaths && state.missingMediaPaths.length) {
        const files = new Set(patch.clips.map(c => c.filePath))
        const remaining = state.missingMediaPaths.filter(path => files.has(path))
        if (remaining.length !== state.missingMediaPaths.length) patch = { ...patch, missingMediaPaths: remaining }
      }
      if ((patch.subtitles !== undefined || patch.timelineDuration !== undefined) &&
          (state.subtitles.length || patch.subtitles?.length)) {
        const mediaEnd = patch.timelineDuration ?? getTimelineDuration(patch.clips ?? state.clips, patch.operationsByClip ?? state.operationsByClip)
        const duration = (patch.subtitles ?? state.subtitles).reduce((end, cue) => Math.max(end, cue.endTime), mediaEnd)
        patch = { ...patch, timelineDuration: duration, currentTime: Math.min(patch.currentTime ?? state.currentTime, duration) }
      }
      const retainedTransitions = rawPatch.transitions && state.transitions.length &&
        !Object.prototype.hasOwnProperty.call(rawPatch, 'selectedTransitionId')
        ? new Set(rawPatch.transitions.map(item => item.id)) : null
      const removedInvalidTransition = retainedTransitions && state.transitions.some(item => !retainedTransitions.has(item.id))
      if (removedInvalidTransition && !Object.prototype.hasOwnProperty.call(rawPatch, 'toast')) {
        cancelToastTimer()
        patch = {
          ...patch,
          toast: {
            message: translate(
              '片段不再满足转场条件，相关转场已自动移除（可撤销）',
              'The clips no longer form a valid cut, so the transition was removed (undo is available)'
            ),
            type: 'info'
          }
        }
        toastTimer = setTimeout(() => {
          baseSet({ toast: null })
          toastTimer = null
        }, 3200)
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'projectDirty')) {
        return patch
      }
      const documentChanged = DOCUMENT_STATE_KEYS.some((key) =>
        Object.prototype.hasOwnProperty.call(patch, key) && patch[key] !== state[key]
      )
      return documentChanged
        ? { ...patch, projectDirty: true, documentRevision: state.documentRevision + 1 }
        : patch
    })
  }

  let documentGeneration = 0
  const loader = createProjectLoader(get, set)
  const persistProject = createProjectSaver(get, set, () => documentGeneration)

  const applyTransitionToCut = (
    type: TransitionEffectType, cut: TransitionCut, duration?: number, options?: HistoryEditOptions
  ): TimelineTransition | null => {
    let appliedId: string | null = null
    let replaced = false
    let rejectedForOverlap = false
    set((state) => {
      const defaultTransition = makeDefaultTransition(type, cut, duration)
      if (!isTimelineTransition(defaultTransition)) return state
      const existingIndex = state.transitions.findIndex(
        (transition) => transition.leftClipId === cut.left.id && transition.rightClipId === cut.right.id
      )
      const transitions = [...state.transitions]
      let candidateId: string
      if (existingIndex >= 0) {
        replaced = true
        candidateId = transitions[existingIndex].id
        transitions[existingIndex] = {
          ...transitions[existingIndex],
          ...(duration === undefined ? {} : {
            startOffset: defaultTransition.startOffset, endOffset: defaultTransition.endOffset
          }),
          type
        }
      } else {
        candidateId = defaultTransition.id
        transitions.push(defaultTransition)
      }
      const normalized = normalizeTransitions(
        transitions,
        state.clips,
        state.operationsByClip,
        existingIndex >= 0
          ? { editedTransitionId: candidateId, preserveNeighborDurations: true }
          : undefined
      )
      const retainedIds = new Set(normalized.map((transition) => transition.id))
      if (
        !retainedIds.has(candidateId) ||
        state.transitions.some((transition) => !retainedIds.has(transition.id))
      ) {
        rejectedForOverlap = true
        return state
      }
      appliedId = candidateId
      return {
        transitions: normalized,
        selectedTransitionId: appliedId,
        selectedClipId: null,
        selectedClipIds: [],
        lastSelectedClipId: null,
        ...historyForEdit(state, options)
      }
    })
    if (!appliedId) {
      if (rejectedForOverlap) {
        get().showToast(
          translate(
            '无法添加：中间片段太短，两个转场会互相重叠',
            'Cannot add: the middle clip is too short for two non-overlapping transitions'
          ),
          'info'
        )
      }
      return null
    }
    get().showToast(
      replaced
        ? translate('转场效果已更新', 'Transition updated')
        : translate('转场已添加，剪辑点已选中', 'Transition added and selected'),
      'success'
    )
    return get().transitions.find((item) => item.id === appliedId) ?? null
  }

  return ({
  // Initial state
  documentId: uid(),
  boundSubtitleSources: [],
  subtitles: [],
  selectedSubtitleId: null,
  subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE },
  clips: [],
  selectedTransitionId: null,
  selectedClipId: null,
  selectedClipIds: [],
  lastSelectedClipId: null,
  linkedGroups: {},
  clipboard: null,
  transitions: [],
  audioFades: [],
  historyPast: [],
  historyFuture: [],
  timelineDuration: 0,
  videoTrackCount: 2,
  audioTrackCount: 2,
  projectSettings: createDefaultProjectSettings(),
  projectFilePath: null,
  projectDirty: false,
  documentRevision: 0,
  recentProjects: [],
  autosaveReady: false,
  missingMediaPaths: [],
  sourceFile: null,
  mediaInfo: null,
  loading: false,
  mediaCacheRevision: 0,
  refreshMediaAfterCacheClear: () => {
      set((state) => ({
        mediaCacheRevision: state.mediaCacheRevision + 1,
        projectDirty: state.projectDirty,
        clips: state.clips.map((clip) => ({
          ...clip,
          mediaInfo: { ...clip.mediaInfo, playbackPath: clip.filePath, playbackIsProxy: false }
        })),
        mediaInfo: state.mediaInfo
          ? { ...state.mediaInfo, playbackPath: state.mediaInfo.filePath, playbackIsProxy: false }
          : null
      }))
      void refreshPlaybackProxies()
  },
  loadingProject: false,
  cancelProjectLoad: loader.cancel,
  error: null,
  operations: [],
  operationsByClip: {},
  currentTime: 0,
  playing: false,
  duration: 0,
  exporting: false,
  exportProgress: null,
  merging: false,
  toast: null,

  openFiles: async () => {
    try {
      const generation = documentGeneration
      const filePaths = await window.api.openFiles()
      if (generation !== documentGeneration || !filePaths || filePaths.length === 0) return
      await get().loadFiles(filePaths)
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : 'Failed to open files',
        loading: false
      })
    }
  },

  loadFiles: (filePaths, options) => {
    const requestedPaths = [...filePaths]
    const generation = documentGeneration
    const task = importQueue.catch(() => undefined).then(async () => {
      const changedDocument = { createdClipIds: [], error: 'Project changed during import' }
      if (generation !== documentGeneration) return changedDocument
      if (options?.signal?.aborted) return { createdClipIds: [], error: 'Import cancelled' }
      if (get().loadingProject) return { createdClipIds: [], error: 'A project is loading' }
      let ownsTransaction = false
      set({ loading: true, error: null })
      try {
        const probed = await mapWithConcurrency(requestedPaths, 3, async (filePath) => ({
          filePath,
          result: await window.api.getMediaInfo(filePath)
        }))
        if (generation !== documentGeneration) return changedDocument
        if (options?.signal?.aborted) throw new Error('Import cancelled')
        const failures = probed.filter(({ result }) => !result.success || !result.data)
        if (options?.atomic && failures.length) {
          throw new Error(failures[0].result.error || `Cannot import ${failures[0].filePath}`)
        }
        const stateBeforeImport = get()
        const existingClips = stateBeforeImport.clips
        let timelineEnd = getTimelineDuration(existingClips, stateBeforeImport.operationsByClip)
        const newClips: TimelineClip[] = []
        const newOperationsByClip: Record<string, MediaOperation[]> = {}
        const newLinkedGroups: Record<string, boolean> = {}

        for (const { filePath, result } of probed) {
          if (!result.success || !result.data) continue
          const info = result.data
          const groupId = uid()
          newLinkedGroups[groupId] = true
          const startTime = timelineEnd
          const duration = info.duration

          if (info.hasVideo) {
            // Sequential imports must form eligible cuts on a single track.
            const trackIndex = 0
            const clip: TimelineClip = {
              id: uid(),
              groupId,
              filePath,
              startTime,
              duration,
              trimBoundStart: 0,
              trimBoundEnd: duration,
              track: 'video',
              trackIndex,
              embeddedAudioEnabled: !info.hasAudio,
              mediaInfo: info
            }
            newClips.push(clip)
            newOperationsByClip[clip.id] = createDefaultOperations(duration)
          }
          if (info.hasAudio) {
            const trackIndex = 0
            const clip: TimelineClip = {
              id: uid(),
              groupId,
              filePath,
              startTime,
              duration,
              trimBoundStart: 0,
              trimBoundEnd: duration,
              track: 'audio',
              trackIndex,
              mediaInfo: info
            }
            newClips.push(clip)
            newOperationsByClip[clip.id] = createDefaultOperations(duration)
          }

          timelineEnd = Math.max(timelineEnd, startTime + duration)
        }

        const mergedClips = [...existingClips, ...newClips]
        if (newClips.length === 0) {
          set({ loading: false, error: null })
          return { createdClipIds: [], error: 'No importable media' }
        }

        const combinedOps = { ...stateBeforeImport.operationsByClip, ...newOperationsByClip }
        const resolvedClips = resolveClipOverlaps(
          mergedClips,
          combinedOps,
          new Set(newClips.map((clip) => clip.id)),
          { ...stateBeforeImport.linkedGroups, ...newLinkedGroups }
        )
        const nextSelectedClipId =
          stateBeforeImport.selectedClipId ||
          newClips.find((clip) => clip.track === 'video')?.id ||
          newClips[0]?.id ||
          null
        const selectedClip = getSelectedClip(resolvedClips, nextSelectedClipId)
        if (options?.signal?.aborted) throw new Error('Import cancelled')
        if (options?.atomic) {
          ownsTransaction = get().beginHistoryTransaction()
          if (!ownsTransaction) throw new Error('Another history transaction is active')
        }

        set({
          clips: resolvedClips,
          selectedTransitionId: null,
          selectedClipId: nextSelectedClipId,
          selectedClipIds: nextSelectedClipId ? [nextSelectedClipId] : [],
          lastSelectedClipId: nextSelectedClipId,
          timelineDuration: getTimelineDuration(resolvedClips, combinedOps),
          operationsByClip: combinedOps,
          linkedGroups: { ...stateBeforeImport.linkedGroups, ...newLinkedGroups },
          ...historyForEdit(stateBeforeImport, { recordHistory: !ownsTransaction }),
          operations: selectedClip ? (combinedOps[selectedClip.id] || []) : [],
          sourceFile: selectedClip?.filePath ?? null,
          mediaInfo: selectedClip?.mediaInfo ?? null,
          duration: selectedClip?.duration ?? 0,
          currentTime: selectedClip ? selectedClip.startTime : stateBeforeImport.currentTime,
          playing: false,
          loading: false,
          error: null
        })

        setDocumentTitle(selectedClip?.filePath ?? null, mergedClips.length)
        if (ownsTransaction) {
          get().commitHistoryTransaction()
          ownsTransaction = false
        }
        if (failures.length > 0) {
          get().showToast(translate(`已导入素材，但有 ${failures.length} 个文件失败`, `Media imported, but ${failures.length} file(s) failed`), 'error')
        }

        const importedPaths = Array.from(new Set(newClips.map((clip) => clip.filePath)))
        void mapWithConcurrency(importedPaths, 2, async (filePath) => {
          if (generation !== documentGeneration) return
          const playback = await preparePlayback(filePath).catch(() => ({ success: false }))
          if (generation !== documentGeneration) return
          set((state) => {
            return {
              clips: state.clips.map((clip) => clip.filePath === filePath
                ? { ...clip, mediaInfo: applyPlaybackResult(clip.mediaInfo, filePath, playback) }
                : clip),
              mediaInfo: state.mediaInfo?.filePath === filePath
                ? applyPlaybackResult(state.mediaInfo, filePath, playback)
                : state.mediaInfo,
              projectDirty: state.projectDirty
            }
          })
        }).catch(() => {})
        return { createdClipIds: newClips.map((clip) => clip.id) }
      } catch (err) {
        if (generation !== documentGeneration) return changedDocument
        if (ownsTransaction) get().rollbackHistoryTransaction()
        const error = err instanceof Error ? err.message : 'Failed to load files'
        set({ error, loading: false })
        return { createdClipIds: [], error }
      }
    })
    importQueue = task
    return task
  },

  openFile: async () => {
    try {
      const generation = documentGeneration
      const filePath = await window.api.openFile()
      if (!filePath || generation !== documentGeneration) return
      await get().loadFile(filePath)
    } catch (err) {
      set({
        error: err instanceof Error ? err.message : 'Failed to open file',
        loading: false
      })
    }
  },

  loadFile: async (filePath: string) => {
    await get().loadFiles([filePath])
  },

  selectClip: (clipId, mode = 'single') => {
    const { clips, operationsByClip, selectedClipIds, lastSelectedClipId, linkedGroups } = get()
    const clip = getSelectedClip(clips, clipId)
    if (!clip) return


    const expandLinked = (ids: string[]): string[] => {
      const expanded = new Set(ids)
      ids.forEach((id) => {
        const base = clips.find((c) => c.id === id)
        if (!base) return
        const isLinked = linkedGroups[base.groupId] !== false
        if (!isLinked) return
        clips.forEach((c) => {
          if (c.groupId === base.groupId) expanded.add(c.id)
        })
      })
      return Array.from(expanded)
    }

    let nextSelectedIds = selectedClipIds
    if (mode === 'single') {
      nextSelectedIds = expandLinked([clipId])
    } else if (mode === 'add') {
      nextSelectedIds = Array.from(new Set([...selectedClipIds, ...expandLinked([clipId])]))
    } else if (mode === 'toggle') {
      const isLinked = linkedGroups[clip.groupId] !== false
      const groupIds = isLinked
        ? clips.filter((c) => c.groupId === clip.groupId).map((c) => c.id)
        : [clipId]
      const hasAny = groupIds.some((id) => selectedClipIds.includes(id))
      nextSelectedIds = hasAny
        ? selectedClipIds.filter((id) => !groupIds.includes(id))
        : [...selectedClipIds, ...groupIds]
      if (nextSelectedIds.length === 0) {
        nextSelectedIds = expandLinked([clipId])
      }
    } else if (mode === 'range') {
      const ordered = getOrderedClips(clips)
      const anchorId = lastSelectedClipId || clipId
      const startIndex = ordered.findIndex((c) => c.id === anchorId)
      const endIndex = ordered.findIndex((c) => c.id === clipId)
      if (startIndex >= 0 && endIndex >= 0) {
        const [from, to] = startIndex < endIndex ? [startIndex, endIndex] : [endIndex, startIndex]
        nextSelectedIds = expandLinked(ordered.slice(from, to + 1).map((c) => c.id))
      } else {
        nextSelectedIds = expandLinked([clipId])
      }
    }

    const primary = nextSelectedIds.includes(clipId) ? clip : getSelectedClip(clips, nextSelectedIds[0]) ?? clip
    const clipOperations = operationsByClip[primary.id] || createDefaultOperations(primary.duration)
    set({
      selectedTransitionId: null,
      selectedClipId: primary.id,
      selectedClipIds: nextSelectedIds,
      lastSelectedClipId: primary.id,
      sourceFile: primary.filePath,
      mediaInfo: primary.mediaInfo,
      duration: primary.duration,
      operations: clipOperations,
      operationsByClip: operationsByClip[primary.id] ? operationsByClip : {
        ...operationsByClip,
        [primary.id]: clipOperations
      },
      projectDirty: get().projectDirty
    })

    setDocumentTitle(primary.filePath, clips.length)
  },

  selectTransition: (transitionId) => {
    if (!get().transitions.some((transition) => transition.id === transitionId)) return
    set({
      selectedTransitionId: transitionId,
      selectedClipId: null,
      selectedClipIds: [],
      lastSelectedClipId: null
    })
  },

  addVideoTrack: () =>
    set((state) => state.videoTrackCount >= 16 ? state : ({ ...historyForEdit(state), videoTrackCount: state.videoTrackCount + 1 })),
  removeVideoTrack: () =>
    set((state) => {
      const nextCount = Math.max(state.videoTrackCount - 1, 1)
      if (nextCount === state.videoTrackCount) return state
      const movedIds = new Set(
        state.clips
          .filter((clip) => clip.track === 'video' && clip.trackIndex >= nextCount)
          .map((clip) => clip.id)
      )
      const updatedClips = state.clips.map((clip) =>
        clip.track === 'video' && clip.trackIndex >= nextCount
          ? { ...clip, trackIndex: nextCount - 1 }
          : clip
      )
      const resolvedClips = resolveClipOverlaps(
        updatedClips,
        state.operationsByClip,
        movedIds,
        state.linkedGroups
      )
      const timelineDuration = getTimelineDuration(resolvedClips, state.operationsByClip)
      return {
        ...historyForEdit(state),
        videoTrackCount: nextCount,
        clips: resolvedClips,
        transitions: normalizeTransitions(state.transitions, resolvedClips, state.operationsByClip),
        timelineDuration,
        currentTime: clampTimelineTime(state.currentTime, timelineDuration)
      }
    }),
  addAudioTrack: () =>
    set((state) => state.audioTrackCount >= 16 ? state : ({ ...historyForEdit(state), audioTrackCount: state.audioTrackCount + 1 })),
  removeAudioTrack: () =>
    set((state) => {
      const nextCount = Math.max(state.audioTrackCount - 1, 1)
      if (nextCount === state.audioTrackCount) return state
      const movedIds = new Set(
        state.clips
          .filter((clip) => clip.track === 'audio' && clip.trackIndex >= nextCount)
          .map((clip) => clip.id)
      )
      const updatedClips = state.clips.map((clip) =>
        clip.track === 'audio' && clip.trackIndex >= nextCount
          ? { ...clip, trackIndex: nextCount - 1 }
          : clip
      )
      const resolvedClips = resolveClipOverlaps(
        updatedClips,
        state.operationsByClip,
        movedIds,
        state.linkedGroups
      )
      const timelineDuration = getTimelineDuration(resolvedClips, state.operationsByClip)
      return {
        ...historyForEdit(state),
        audioTrackCount: nextCount,
        clips: resolvedClips,
        audioFades: normalizeAudioFades(state.audioFades, resolvedClips, state.operationsByClip),
        timelineDuration,
        currentTime: clampTimelineTime(state.currentTime, timelineDuration)
      }
    }),

  moveClip: (clipId, patch, options) =>
    set((state) => {
      const clipsById = new Map(state.clips.map((item) => [item.id, item]))
      const clipsByGroup = new Map<string, TimelineClip[]>()
      state.clips.forEach((item) => {
        const group = clipsByGroup.get(item.groupId)
        if (group) group.push(item)
        else clipsByGroup.set(item.groupId, [item])
      })
      const clip = clipsById.get(clipId)
      if (!clip) return state
      const shouldRecordHistory = options?.recordHistory !== false
      const historyPast = shouldRecordHistory
        ? appendHistory(state.historyPast, takeSnapshot(state))
        : state.historyPast

      const nextStartTime = patch.startTime ?? clip.startTime
      const delta = nextStartTime - clip.startTime
      const isMulti = options?.moveSelection !== false && state.selectedClipIds.includes(clipId) && state.selectedClipIds.length > 1

      const affectedIds = new Set<string>()
      const addLinkedGroup = (baseClip: TimelineClip): void => {
        const isLinked = state.linkedGroups[baseClip.groupId] !== false
        if (!isLinked) return
        clipsByGroup.get(baseClip.groupId)?.forEach((item) => affectedIds.add(item.id))
      }

      if (isMulti && delta !== 0) {
        state.selectedClipIds.forEach((id) => affectedIds.add(id))
        state.selectedClipIds.forEach((id) => {
          const base = clipsById.get(id)
          if (base) addLinkedGroup(base)
        })
      } else {
        affectedIds.add(clipId)
        addLinkedGroup(clip)
      }

      const activeClipIds = new Set(affectedIds)
      const updatedClips = state.clips.map((c) => {
        if (!affectedIds.has(c.id)) return c
        const next: TimelineClip = {
          ...c,
          startTime: c.id === clipId || delta !== 0 ? Math.max(0, c.startTime + delta) : c.startTime
        }
        if (c.id === clipId && patch.trackIndex !== undefined) {
          next.trackIndex = patch.trackIndex
        }
        return next
      })
      const resolvedClips = resolveClipOverlaps(
        updatedClips,
        state.operationsByClip,
        activeClipIds,
        state.linkedGroups
      )
      const nextTimelineDuration = getTimelineDuration(resolvedClips, state.operationsByClip)

      return {
        clips: resolvedClips,
        transitions: normalizeTransitions(state.transitions, resolvedClips, state.operationsByClip),
        audioFades: normalizeAudioFades(state.audioFades, resolvedClips, state.operationsByClip),
        timelineDuration: nextTimelineDuration,
        currentTime: clampTimelineTime(state.currentTime, nextTimelineDuration),
        historyPast,
        historyFuture: shouldRecordHistory ? [] : state.historyFuture
      }
    }),

  trimClipEdge: (clipId, edge, deltaSeconds, options) =>
    set((state) => {
      const clip = state.clips.find((c) => c.id === clipId)
      if (!clip) return state
      const shouldRecordHistory = options?.recordHistory !== false
      const historyPast = shouldRecordHistory
        ? appendHistory(state.historyPast, takeSnapshot(state))
        : state.historyPast

      const isLinked = state.linkedGroups[clip.groupId] !== false
      const affectedClips = isLinked
        ? state.clips.filter((c) => c.groupId === clip.groupId)
        : [clip]

      const newOperationsByClip = { ...state.operationsByClip }
      const updatedClips = [...state.clips]
      const MIN_VISIBLE = 0.05

      for (const target of affectedClips) {
        const ops = newOperationsByClip[target.id] || createDefaultOperations(target.duration)
        const trimOp = ops.find((op) => op.type === 'trim')
        if (!trimOp) continue
        const bounds = getClipTrimBounds(target)
        const { trimStart, trimEnd } = getClipTrimValues(target, state.operationsByClip)
        const speedRate = getSpeedRate(ops)
        const deltaMedia = deltaSeconds * speedRate
        const minVisibleMedia = MIN_VISIBLE * speedRate

        let newTrimStart = trimStart
        let newTrimEnd = trimEnd
        let newStartTime = target.startTime

        if (edge === 'start') {
          const earliest = Math.max(bounds.min, trimStart - target.startTime * speedRate)
          newTrimStart = Math.max(earliest, Math.min(trimStart + deltaMedia, trimEnd - minVisibleMedia))
          const actualDeltaMedia = newTrimStart - trimStart
          const actualDeltaTimeline = actualDeltaMedia / speedRate
          newStartTime = Math.max(0, target.startTime + actualDeltaTimeline)
        } else {
          newTrimEnd = Math.min(bounds.max, Math.max(trimEnd + deltaMedia, trimStart + minVisibleMedia))
        }

        const updatedOps = ops.map((op) =>
          op.type === 'trim'
            ? { ...op, enabled: true, params: { startTime: newTrimStart, endTime: newTrimEnd } as TrimParams }
            : op
        )

        newOperationsByClip[target.id] = updatedOps
        const idx = updatedClips.findIndex((c) => c.id === target.id)
        if (idx >= 0) {
          updatedClips[idx] = { ...updatedClips[idx], startTime: newStartTime }
        }
      }
      const activeClipIds = new Set(affectedClips.map((clipItem) => clipItem.id))
      const resolvedClips = resolveClipOverlaps(
        updatedClips,
        newOperationsByClip,
        activeClipIds,
        state.linkedGroups
      )
      const nextTimelineDuration = getTimelineDuration(resolvedClips, newOperationsByClip)

      return {
        clips: resolvedClips,
        operationsByClip: newOperationsByClip,
        transitions: normalizeTransitions(state.transitions, resolvedClips, newOperationsByClip),
        audioFades: normalizeAudioFades(state.audioFades, resolvedClips, newOperationsByClip),
        operations: state.selectedClipId ? (newOperationsByClip[state.selectedClipId] || state.operations) : state.operations,
        timelineDuration: nextTimelineDuration,
        currentTime: clampTimelineTime(state.currentTime, nextTimelineDuration),
        historyPast,
        historyFuture: shouldRecordHistory ? [] : state.historyFuture
      }
    }),

  splitClipAtPlayhead: () => {
    get().splitClipAtTime(get().currentTime)
  },

  splitClipAtTime: (time, clipId, options) => {
    const state = get()
    const { clips, operationsByClip, linkedGroups } = state
    const failure = (error: string) => ({ ok: false, createdClipIds: [], affectedClipIds: [], error })
    if (!Number.isFinite(time)) return failure('Invalid split time')
    const target = clips.find((clip) => clip.id === clipId)
    if (clipId !== undefined && !target) return failure(`Unknown clip: ${clipId}`)
    const candidates = target
      ? clips.filter((clip) => clip === target || (clip.groupId === target.groupId && linkedGroups[target.groupId] !== false))
      : clips
    const toSplit = candidates.filter((clip) => {
      const { start, end } = getClipTimelineRange(clip, operationsByClip)
      return time > start + 0.01 && time < end - 0.01
    })
    if (!toSplit.length || (target && toSplit.length !== candidates.length)) {
      return failure('Split time must be inside the visible range of each addressed clip')
    }

    const splitIds = new Set(toSplit.map((clip) => clip.id))
    const audioGroups = new Set(clips.filter((clip) => clip.track === 'audio').map((clip) => clip.groupId))
    const tailIds = new Map<string, string>()
    const tailGroups = new Map<string, string>()
    const newGroups = { ...linkedGroups }
    const newOps = { ...operationsByClip }
    const newClips = clips.flatMap((clip) => {
      if (!splitIds.has(clip.id)) return [clip]
      const split = timelineTimeToMediaTime(clip, operationsByClip, time)
      const range = getClipTimelineRange(clip, operationsByClip)
      const groupId = tailGroups.get(clip.groupId) ?? uid()
      tailGroups.set(clip.groupId, groupId)
      newGroups[groupId] = linkedGroups[clip.groupId] !== false
      const head = { ...clip, trimBoundEnd: split }
      const tail = { ...clip, id: uid(), groupId, startTime: time, trimBoundStart: split }
      if (clip.track === 'video' && audioGroups.has(clip.groupId)) tail.embeddedAudioEnabled = false
      tailIds.set(clip.id, tail.id)
      const ops = operationsByClip[clip.id] || createDefaultOperations(clip.duration)
      newOps[head.id] = ops.map((op) => op.type === 'trim'
        ? { ...op, params: { startTime: range.trimStart, endTime: split } } : op)
      newOps[tail.id] = ops.map((op) => ({
        ...op, id: uid(), params: op.type === 'trim'
          ? { startTime: split, endTime: range.trimEnd } : { ...op.params }
      }))
      return [head, tail]
    })
    const createdClipIds = Array.from(tailIds.values())
    const affectedClipIds = [...Array.from(splitIds), ...createdClipIds]
    const resolved = resolveClipOverlaps(newClips, newOps, new Set(affectedClipIds), newGroups)
    const transitions = state.transitions.map((item) => ({
      ...item, leftClipId: tailIds.get(item.leftClipId) ?? item.leftClipId
    }))
    const heads = new Map(toSplit.map((clip) => [clip.id, clip]))
    const fades = state.audioFades.flatMap((fade) => {
      const head = heads.get(fade.clipId)
      if (!head) return [fade]
      const offset = time - head.startTime
      // Keep a crossing envelope on its original edge, without restarting it on both halves.
      if (fade.startOffset >= offset || (fade.endOffset > offset && fade.kind === 'out')) {
        return [{ ...fade, clipId: tailIds.get(head.id)!, startOffset: Math.max(0, fade.startOffset - offset),
          endOffset: fade.endOffset - offset }]
      }
      return [{ ...fade, endOffset: Math.min(fade.endOffset, offset) }]
    })
    const nextSources = splitCaptionSources(state.boundSubtitleSources, tailIds, resolved)
    if (nextSources.length + state.subtitles.filter(c => !c.clipId).length > MAX_SUBTITLE_CUES) {
      return failure('Split would exceed the subtitle count limit')
    }
    set({
      boundSubtitleSources: nextSources,
      clips: resolved, operationsByClip: newOps, linkedGroups: newGroups,
      transitions: normalizeTransitions(transitions, resolved, newOps),
      audioFades: normalizeAudioFades(fades, resolved, newOps),
      operations: state.selectedClipId ? newOps[state.selectedClipId] : state.operations,
      timelineDuration: getTimelineDuration(resolved, newOps),
      ...historyForEdit(state, options)
    })
    return { ok: true, createdClipIds, affectedClipIds }
  },

  copySelectedClips: () =>
    set((state) => {
      if (state.selectedClipIds.length === 0) {
        return state
      }
      const selectedIdSet = new Set(state.selectedClipIds)
      const linked = new Set(state.clips.filter(c => selectedIdSet.has(c.id) && state.linkedGroups[c.groupId] !== false).map(c => c.groupId))
      for (const clip of state.clips) if (linked.has(clip.groupId)) selectedIdSet.add(clip.id)
      const selectedClips = state.clips.filter((clip) => selectedIdSet.has(clip.id))
      if (selectedClips.length === 0) {
        return state
      }
      const minStartTime = Math.min(...selectedClips.map((clip) => clip.startTime))
      const copiedClips = structuredClone(selectedClips)
      const copiedOps: Record<string, MediaOperation[]> = {}
      const copiedLinkedGroups: Record<string, boolean> = {}
      copiedClips.forEach((clip) => {
        copiedOps[clip.id] = structuredClone(
          state.operationsByClip[clip.id] || createDefaultOperations(clip.duration)
        )
        copiedLinkedGroups[clip.groupId] = state.linkedGroups[clip.groupId] !== false
      })
      return {
        clipboard: {
          clips: copiedClips,
          boundSubtitleSources: state.boundSubtitleSources.filter(c => selectedIdSet.has(c.clipId!)),
          operationsByClip: copiedOps,
          linkedGroups: copiedLinkedGroups,
          transitions: structuredClone(state.transitions.filter((item) =>
            selectedIdSet.has(item.leftClipId) && selectedIdSet.has(item.rightClipId))),
          audioFades: structuredClone(state.audioFades.filter((item) => selectedIdSet.has(item.clipId))),
          minStartTime
        }
      }
    }),

  cutSelectedClips: () => {
    const { selectedClipIds, copySelectedClips, deleteSelectedClips } = get()
    if (selectedClipIds.length === 0) {
      return
    }
    copySelectedClips()
    deleteSelectedClips()
  },

  pasteCopiedClips: () =>
    set((state) => {
      const clipboard = state.clipboard
      if (!clipboard || clipboard.clips.length === 0) {
        return state
      }

      if (clipboard.boundSubtitleSources.length + state.boundSubtitleSources.length +
          state.subtitles.filter(c => !c.clipId).length > MAX_SUBTITLE_CUES) {
        return { toast: { type: 'error' as const, message: translate('粘贴后字幕数量将超出上限', 'Paste would exceed the subtitle count limit') } }
      }
      const historyPast = appendHistory(state.historyPast, takeSnapshot(state))
      const groupMap = new Map<string, string>()
      const oldClipIdByNewClipId = new Map<string, string>()
      clipboard.clips.forEach((clip) => {
        if (!groupMap.has(clip.groupId)) {
          groupMap.set(clip.groupId, uid())
        }
      })

      const pastedClips = clipboard.clips.map((clip) => {
        const newId = uid()
        oldClipIdByNewClipId.set(newId, clip.id)
        const mappedGroupId = groupMap.get(clip.groupId) || uid()
        const offset = clip.startTime - clipboard.minStartTime
        return {
          ...clip,
          id: newId,
          groupId: mappedGroupId,
          startTime: Math.max(0, state.currentTime + offset)
        }
      })

      const pastedOpsByClip: Record<string, MediaOperation[]> = {}
      pastedClips.forEach((clip) => {
        const sourceClipId = oldClipIdByNewClipId.get(clip.id)
        if (!sourceClipId) {
          pastedOpsByClip[clip.id] = createDefaultOperations(clip.duration)
          return
        }
        const sourceOps = clipboard.operationsByClip[sourceClipId] || createDefaultOperations(clip.duration)
        pastedOpsByClip[clip.id] = sourceOps.map((op) => ({ ...op, id: uid(), params: structuredClone(op.params) }))
      })

      const nextOpsByClip = { ...state.operationsByClip, ...pastedOpsByClip }
      const newClipIdByOldClipId = new Map(
        Array.from(oldClipIdByNewClipId).map(([newId, oldId]) => [oldId, newId])
      )
      const pastedTransitions = clipboard.transitions.map((item) => ({
        ...item, id: uid(),
        leftClipId: newClipIdByOldClipId.get(item.leftClipId)!,
        rightClipId: newClipIdByOldClipId.get(item.rightClipId)!
      }))
      const pastedFades = clipboard.audioFades.map((item) => ({
        ...item, id: uid(), clipId: newClipIdByOldClipId.get(item.clipId)!
      }))
      const nextLinkedGroups = { ...state.linkedGroups }
      groupMap.forEach((newGroupId, oldGroupId) => {
        nextLinkedGroups[newGroupId] = clipboard.linkedGroups[oldGroupId] !== false
      })

      const resolvedClips = resolveClipOverlaps(
        [...state.clips, ...pastedClips],
        nextOpsByClip,
        new Set(pastedClips.map((clip) => clip.id)),
        nextLinkedGroups
      )
      const nextTimelineDuration = getTimelineDuration(resolvedClips, nextOpsByClip)
      const nextSelectedClipId =
        pastedClips.find((clip) => clip.track === 'video')?.id ||
        pastedClips[0]?.id ||
        null
      const nextSelectedClipIds = pastedClips.map((clip) => clip.id)
      const selectedClip = nextSelectedClipId
        ? resolvedClips.find((clip) => clip.id === nextSelectedClipId) || null
        : null

      return {
        clips: resolvedClips,
        operationsByClip: nextOpsByClip,
        boundSubtitleSources: [...state.boundSubtitleSources, ...clipboard.boundSubtitleSources.map(cue => ({
          ...cue, id: uid(), clipId: newClipIdByOldClipId.get(cue.clipId!)!
        }))],
        transitions: normalizeTransitions([...state.transitions, ...pastedTransitions], resolvedClips, nextOpsByClip),
        audioFades: normalizeAudioFades([...state.audioFades, ...pastedFades], resolvedClips, nextOpsByClip),
        videoTrackCount: Math.max(state.videoTrackCount, ...pastedClips.filter((clip) => clip.track === 'video').map((clip) => clip.trackIndex + 1)),
        audioTrackCount: Math.max(state.audioTrackCount, ...pastedClips.filter((clip) => clip.track === 'audio').map((clip) => clip.trackIndex + 1)),
        linkedGroups: nextLinkedGroups,
        selectedTransitionId: null,
        selectedClipId: nextSelectedClipId,
        selectedClipIds: nextSelectedClipIds,
        lastSelectedClipId: nextSelectedClipId,
        operations: selectedClip ? (nextOpsByClip[selectedClip.id] || []) : [],
        sourceFile: selectedClip?.filePath ?? null,
        mediaInfo: selectedClip?.mediaInfo ?? null,
        duration: selectedClip?.duration ?? 0,
        timelineDuration: nextTimelineDuration,
        currentTime: clampTimelineTime(state.currentTime, nextTimelineDuration),
        historyPast,
        historyFuture: []
      }
    }),

  mergeSelectedClips: createProjectMerger(get, set),

  deleteClip: (clipId) =>
    set((state) => {
      if (!state.clips.some((clip) => clip.id === clipId)) return state
      const historyPast = appendHistory(state.historyPast, takeSnapshot(state))
      const updatedClips = disableEmbeddedAudioForRemovedAudioClips(
        state.clips,
        state.clips.filter((c) => c.id !== clipId),
        new Set([clipId])
      )
      const newOpsByClip = { ...state.operationsByClip }
      delete newOpsByClip[clipId]
      const resolvedClips = resolveClipOverlaps(updatedClips, newOpsByClip, new Set(), state.linkedGroups)

      const needNewSelection = state.selectedClipId === clipId
      const nextSelectedId = needNewSelection
        ? (resolvedClips[0]?.id ?? null)
        : state.selectedClipId
      const nextClip = resolvedClips.find((c) => c.id === nextSelectedId) ?? null
      const nextSelectedIds = state.selectedClipIds.filter((id) => id !== clipId)

      return {
        clips: resolvedClips,
        transitions: state.transitions.filter(
          (item) => item.leftClipId !== clipId && item.rightClipId !== clipId
        ),
        audioFades: state.audioFades.filter((item) => item.clipId !== clipId),
        operationsByClip: newOpsByClip,
        selectedClipId: nextSelectedId,
        selectedClipIds: nextSelectedIds.length > 0 ? nextSelectedIds : nextSelectedId ? [nextSelectedId] : [],
        lastSelectedClipId: nextSelectedId,
        sourceFile: nextClip?.filePath ?? null,
        mediaInfo: nextClip?.mediaInfo ?? null,
        duration: nextClip?.duration ?? 0,
        operations: nextSelectedId ? (newOpsByClip[nextSelectedId] || []) : [],
        timelineDuration: getTimelineDuration(resolvedClips, newOpsByClip),
        currentTime: Math.min(state.currentTime, getTimelineDuration(resolvedClips, newOpsByClip)),
        playing: false,
        historyPast,
        historyFuture: []
      }
    }),

  selectAllClips: () => set((state) => {
    if (state.clips.length === 0) return state
    const primary = getSelectedClip(state.clips, state.selectedClipId) || state.clips[0]
    return {
      selectedClipId: primary.id, selectedClipIds: state.clips.map((clip) => clip.id),
      selectedTransitionId: null, lastSelectedClipId: primary.id,
      sourceFile: primary.filePath, mediaInfo: primary.mediaInfo, duration: primary.duration,
      operations: state.operationsByClip[primary.id] || []
    }
  }),

  clearSelection: () => set({
    selectedSubtitleId: null,
    selectedClipId: null, selectedClipIds: [], selectedTransitionId: null,
    lastSelectedClipId: null, operations: []
  }),

  selectSubtitle: (id) => {
    if (id === null) set({ selectedSubtitleId: null })
    else if (get().subtitles.some(cue => cue.id === id)) {
      set({ selectedSubtitleId: id, selectedClipId: null, selectedClipIds: [], selectedTransitionId: null,
        lastSelectedClipId: null, operations: [] })
    }
  },

  addSubtitle: (input, options) => {
    const state = get()
    const cue = { ...input, id: input.id === undefined ? uid() : input.id }
    if (!isSubtitleCue(cue) || !canBindCue(cue, state) ||
        state.boundSubtitleSources.length + state.subtitles.filter(c => !c.clipId).length >= MAX_SUBTITLE_CUES ||
        state.boundSubtitleSources.some(s => s.id === cue.id) || state.subtitles.some(s => s.id === cue.id)) return null
    set({ subtitles: sortSubtitles([...state.subtitles, structuredClone(cue)]), ...historyForEdit(state, options) })
    return cue
  },

  updateSubtitle: (id, patch, options) => {
    const state = get()
    const current = state.subtitles.find(cue => cue.id === id)
    if (!current) return false
    const updated = { ...current, ...patch, id }
    if (!isSubtitleCue(updated) || !canBindCue(updated, state)) return false
    if (JSON.stringify(current) !== JSON.stringify(updated)) {
      set({ subtitles: sortSubtitles(state.subtitles.map(cue => cue.id === id ? structuredClone(updated) : cue)),
        ...historyForEdit(state, options) })
    }
    return true
  },

  deleteSubtitles: (ids, options) => {
    const state = get()
    const requested = new Set(ids)
    const removed = state.subtitles.filter(cue => requested.has(cue.id)).map(cue => cue.id)
    if (removed.length) {
      set({ subtitles: state.subtitles.filter(cue => !requested.has(cue.id)),
        selectedSubtitleId: state.selectedSubtitleId && requested.has(state.selectedSubtitleId) ? null : state.selectedSubtitleId,
        ...historyForEdit(state, options) })
    }
    return removed
  },

  replaceSubtitles: (inputs, options) => {
    if (!Array.isArray(inputs) || inputs.length > MAX_SUBTITLE_CUES) return []
    const cues = inputs.map(input => ({ ...input, id: input?.id === undefined ? uid() : input.id }))
    if (!isSubtitleCueList(cues)) return []
    const state = get()
    const ids = new Set(cues.map(c => c.id))
    const retainedTitles = state.subtitles.filter(c => c.title && !ids.has(c.id))
    const sorted = sortSubtitles([...cues, ...retainedTitles])
    if (sorted.length > MAX_SUBTITLE_CUES || sorted.some(c => !canBindCue(c, state))) return []
    if (JSON.stringify(state.subtitles) !== JSON.stringify(sorted) || (!cues.length && state.boundSubtitleSources.length)) {
      const keepHidden = state.subtitles.every(c => c.title || ids.has(c.id)) && cues.length > 0
      const sources = sourcesForEdits(state, sorted, state, keepHidden)
      if (sources.length + sorted.filter(c => !c.clipId).length > MAX_SUBTITLE_CUES) return []
      set({ subtitles: structuredClone(sorted), boundSubtitleSources: sources,
        selectedSubtitleId: sorted.some(cue => cue.id === state.selectedSubtitleId) ? state.selectedSubtitleId : null,
        ...historyForEdit(state, options) })
    }
    return sortSubtitles(cues)
  },

  setSubtitleStyle: (patch, options) => {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
        Object.keys(patch).some(key => !Object.prototype.hasOwnProperty.call(DEFAULT_SUBTITLE_STYLE, key))) return false
    const state = get()
    const style = { ...state.subtitleStyle, ...patch }
    if (!isSubtitleStyle(style)) return false
    if (JSON.stringify(style) !== JSON.stringify(state.subtitleStyle)) {
      set({ subtitleStyle: style, ...historyForEdit(state, options) })
    }
    return true
  },

  removeTimelineGaps: (options: HistoryEditOptions = {}) => set((state) => {
    const gaps = findEmptyIntervals(state.clips, state.operationsByClip)
    if (gaps.length === 0) return state
    const remapTime = createGapTimeMapper(gaps)
    const clips = state.clips.map((clip) => ({
      ...clip, startTime: remapTime(clip.startTime)
    }))
    return {
      clips, playing: false,
      subtitles: remapUnboundCaptions(state.subtitles, remapTime),
      currentTime: remapTime(state.currentTime),
      timelineDuration: getTimelineDuration(clips, state.operationsByClip),
      transitions: normalizeTransitions(state.transitions, clips, state.operationsByClip),
      ...historyForEdit(state, options)
    }
  }),

  deleteSelectedClips: (options) => {
    get().deleteClipsByIds(get().selectedClipIds, options)
  },

  deleteClipsByIds: (clipIds, options) => {
    const state = get()
    const requested = new Set(clipIds)
    const removeSet = new Set(state.clips.filter((clip) => requested.has(clip.id)).map((clip) => clip.id))
    if (!removeSet.size) return []
    const removedGroups = new Set(state.clips.filter((clip) =>
      removeSet.has(clip.id) && state.linkedGroups[clip.groupId] !== false
    ).map((clip) => clip.groupId))
    state.clips.forEach((clip) => {
      if (removedGroups.has(clip.groupId)) removeSet.add(clip.id)
    })
    const updatedClips = disableEmbeddedAudioForRemovedAudioClips(
      state.clips,
      state.clips.filter((c) => !removeSet.has(c.id)),
      removeSet
    )
    const newOpsByClip = { ...state.operationsByClip }
    removeSet.forEach((id) => delete newOpsByClip[id])
    const gaps = options?.closeGap ? findEmptyIntervals(updatedClips, newOpsByClip,
      state.clips.filter((clip) => removeSet.has(clip.id)).map((clip) => getClipTimelineRange(clip, state.operationsByClip))
    ) : []
    const remapTime = createGapTimeMapper(gaps)
    const resolvedClips = gaps.length ? updatedClips.map((clip) => {
      const startTime = remapTime(clip.startTime)
      return startTime === clip.startTime ? clip : { ...clip, startTime }
    }) : updatedClips
    const nextDuration = getTimelineDuration(resolvedClips, newOpsByClip)

    const survivingSelection = state.selectedClipIds.filter((id) => !removeSet.has(id))
    const nextSelectedId = state.selectedClipId && removeSet.has(state.selectedClipId)
      ? survivingSelection[0] ?? resolvedClips[0]?.id ?? null : state.selectedClipId
    const nextClip = resolvedClips.find((c) => c.id === nextSelectedId) ?? null

    set({
      clips: resolvedClips,
      ...(gaps.length && { subtitles: remapUnboundCaptions(state.subtitles, remapTime) }),
      transitions: normalizeTransitions(state.transitions.filter(
        (item) => !removeSet.has(item.leftClipId) && !removeSet.has(item.rightClipId)
      ), resolvedClips, newOpsByClip),
      audioFades: state.audioFades.filter((item) => !removeSet.has(item.clipId)),
      operationsByClip: newOpsByClip,
      selectedClipId: nextSelectedId,
      selectedClipIds: survivingSelection.length ? survivingSelection : nextSelectedId ? [nextSelectedId] : [],
      lastSelectedClipId: state.lastSelectedClipId && !removeSet.has(state.lastSelectedClipId)
        ? state.lastSelectedClipId : nextSelectedId,
      sourceFile: nextClip?.filePath ?? null,
      mediaInfo: nextClip?.mediaInfo ?? null,
      duration: nextClip?.duration ?? 0,
      operations: nextSelectedId ? (newOpsByClip[nextSelectedId] || []) : [],
      timelineDuration: nextDuration,
      currentTime: Math.min(remapTime(state.currentTime), nextDuration),
      playing: false,
      ...historyForEdit(state, options)
    })
    return Array.from(removeSet)
  },

  setCurrentTime: (time) =>
    set((state) => ({
      currentTime: Math.max(0, Math.min(time, state.timelineDuration))
    })),
  setPlaying: (playing) => set({ playing }),
  setClipDuration: (clipId, duration) => {
    const { clips, operationsByClip, selectedClipId } = get()
    const clip = clips.find((c) => c.id === clipId)
    if (!clip) return

    const ops = operationsByClip[clipId] || createDefaultOperations(clip.duration)
    const nextOps = ops.map((op) =>
      op.type === 'trim'
        ? { ...op, params: { ...op.params, endTime: Math.min((op.params as TrimParams).endTime, duration) } }
        : op
    )
    const nextOpsByClip = { ...operationsByClip, [clipId]: nextOps }
    const nextClips = clips.map((c) => {
      if (c.id !== clipId) return c
      const nextBoundStart = Math.max(0, Math.min(c.trimBoundStart ?? 0, duration))
      const nextBoundEnd = Math.max(nextBoundStart, Math.min(c.trimBoundEnd ?? duration, duration))
      return { ...c, duration, trimBoundStart: nextBoundStart, trimBoundEnd: nextBoundEnd }
    })
    const nextOperations = clipId === selectedClipId ? nextOps : get().operations
    const resolvedClips = resolveClipOverlaps(
      nextClips,
      nextOpsByClip,
      new Set([clipId]),
      get().linkedGroups
    )
    const nextTimelineDuration = getTimelineDuration(resolvedClips, nextOpsByClip)
    set({
      clips: resolvedClips,
      transitions: normalizeTransitions(get().transitions, resolvedClips, nextOpsByClip),
      audioFades: normalizeAudioFades(get().audioFades, resolvedClips, nextOpsByClip),
      duration: clipId === selectedClipId ? duration : get().duration,
      operations: nextOperations,
      operationsByClip: nextOpsByClip,
      timelineDuration: nextTimelineDuration,
      currentTime: clampTimelineTime(get().currentTime, nextTimelineDuration)
    })
  },

  activateClip: (clipId) => {
    const { clips, operationsByClip } = get()
    const clip = getSelectedClip(clips, clipId)
    if (!clip) return

    const clipOperations =
      operationsByClip[clipId] || createDefaultOperations(clip.duration)

    set({
      selectedTransitionId: null,
      selectedClipId: clipId,
      selectedClipIds: [clipId],
      lastSelectedClipId: clipId,
      sourceFile: clip.filePath,
      mediaInfo: clip.mediaInfo,
      duration: clip.duration,
      operations: clipOperations,
      operationsByClip: {
        ...operationsByClip,
        [clipId]: clipOperations
      }
    })

    setDocumentTitle(clip.filePath, clips.length)
  },

  toggleGroupLink: (groupId) =>
    set((state) => {
      const historyPast = appendHistory(state.historyPast, takeSnapshot(state))
      const nextLinked = !(state.linkedGroups[groupId] !== false)
      const primaryClip = state.selectedClipId
        ? state.clips.find((clip) => clip.id === state.selectedClipId)
        : undefined
      let selectedClipIds = state.selectedClipIds

      if (primaryClip?.groupId === groupId) {
        if (nextLinked) {
          selectedClipIds = Array.from(new Set([
            ...state.selectedClipIds,
            ...state.clips.filter((clip) => clip.groupId === groupId).map((clip) => clip.id)
          ]))
        } else {
          selectedClipIds = state.selectedClipIds.filter((id) => {
            if (id === state.selectedClipId) return true
            return state.clips.find((clip) => clip.id === id)?.groupId !== groupId
          })
        }
      }

      return {
        linkedGroups: {
          ...state.linkedGroups,
          [groupId]: nextLinked
        },
        selectedClipIds,
        historyPast,
        historyFuture: []
      }
    }),

  updateOperation: (id, patch) =>
    set((state) => {
      if (!state.selectedClipId) return state
      const updated = state.operations.map((op) =>
        op.id === id ? { ...op, ...patch } : op
      )
      const targetOp = updated.find((op) => op.id === id)
      const shouldUpdateTimeline = targetOp?.type === 'speed' || targetOp?.type === 'trim'
      const nextOpsByClip = {
        ...state.operationsByClip,
        [state.selectedClipId]: updated
      }
      const resolvedClips = shouldUpdateTimeline
        ? resolveClipOverlaps(state.clips, nextOpsByClip, new Set([state.selectedClipId]), state.linkedGroups)
        : state.clips
      const nextTimelineDuration = shouldUpdateTimeline
        ? getTimelineDuration(resolvedClips, nextOpsByClip)
        : state.timelineDuration
      return {
        operations: updated,
        operationsByClip: nextOpsByClip,
        clips: resolvedClips,
        transitions: shouldUpdateTimeline
          ? normalizeTransitions(state.transitions, resolvedClips, nextOpsByClip)
          : state.transitions,
        audioFades: shouldUpdateTimeline
          ? normalizeAudioFades(state.audioFades, resolvedClips, nextOpsByClip)
          : state.audioFades,
        timelineDuration: nextTimelineDuration,
        currentTime: shouldUpdateTimeline
          ? clampTimelineTime(state.currentTime, nextTimelineDuration)
          : state.currentTime
      }
    }),

  setTrim: params => {
    const { selectedClipId, setClipTrimById } = get()
    if (selectedClipId) setClipTrimById(selectedClipId, params)
  },

  setClipTrimById: (clipId, params, options) => {
    const state = get()
    const clip = state.clips.find((item) => item.id === clipId)
    if (!clip || (params.startTime === undefined && params.endTime === undefined) ||
        Object.values(params).some((value) => value !== undefined && !Number.isFinite(value))) return false
    if (params.startTime !== undefined && params.endTime !== undefined && params.startTime >= params.endTime) return false
    const { min, max } = getClipTrimBounds(clip)
    const { trimStart, trimEnd, speedRate } = getClipTimelineRange(clip, state.operationsByClip)
    const minimum = Math.min(max - min, 0.05 * speedRate)
    const start = clampNumber(params.startTime ?? trimStart, min, max - minimum)
    const end = clampNumber(params.endTime ?? trimEnd, min + minimum, max)
    const startTime = params.endTime === undefined ? Math.min(start, end - minimum) : start
    const endTime = Math.max(end, startTime + minimum)
    return state.setClipOperationById(clipId, 'trim', { startTime, endTime }, true, options)
  },

  setClipOperationById: (clipId, type, params, enabled, options) => {
    const state = get()
    const clip = state.clips.find((item) => item.id === clipId)
    if (!clip || !params || typeof params !== 'object' || Array.isArray(params) ||
        (enabled !== undefined && typeof enabled !== 'boolean') ||
        (enabled === undefined && !Object.keys(params).length)) return false

    let targets = [clip]
    const changesTiming = type === 'trim' || type === 'speed'
    if (type === 'volume' || type === 'pitch') {
      const id = getLinkedAudioClipId(state.clips, state.linkedGroups, clipId)
      const audio = state.clips.find((item) => item.id === id)
      if (!audio || !audio.mediaInfo.hasAudio) return false
      targets = [audio]
    } else if ((type === 'transform' || type === 'privacy' || type === 'crop') && clip.track !== 'video') {
      return false
    } else if ((changesTiming || type === 'fade') && state.linkedGroups[clip.groupId] !== false) {
      targets = state.clips.filter((item) => item.groupId === clip.groupId)
    }

    const newOps = { ...state.operationsByClip }
    const changedIds = new Set<string>()
    for (const target of targets) {
      let ops = newOps[target.id] ?? []
      if (!ops.some(op => op.type === type)) {
        ops = type === 'crop'
          ? [...ops, { id: uid(), type, enabled: false, params: fullFrame(target.mediaInfo) }]
          : normalizeOperationsForClip(target, ops)
      }
      const current = ops.find((op) => op.type === type)
      if (!current || Object.entries(params).some(([key, value]) =>
        !Object.prototype.hasOwnProperty.call(current.params, key) || typeof value !== typeof Reflect.get(current.params, key)
      )) return false
      const bounds = getClipTrimBounds(target)
      const bounded = clampOperationPatch(type, params, bounds)
      if (options?.rejectOutOfBounds && Object.keys(params).some((key) => bounded[key] !== params[key])) return false
      const next = { ...current, params: { ...current.params, ...bounded } }
      if (!isMediaOperation(next)) return false
      if (type === 'crop' && !cropFits(next.params as CropParams, target.mediaInfo)) return false
      let active = true
      switch (type) {
        case 'trim': {
          const { startTime, endTime } = next.params as TrimParams
          if (startTime < bounds.min || endTime > bounds.max || endTime <= startTime) return false
          break
        }
        case 'speed': active = (next.params as SpeedParams).rate !== 1; break
        case 'volume': case 'pitch': active = (next.params as VolumeParams).percent !== 100; break
        case 'fade': {
          const fade = next.params as FadeParams
          active = fade.fadeIn > 0 || fade.fadeOut > 0
          break
        }
      }
      next.enabled = enabled ?? active
      if (ops === newOps[target.id] && current.enabled === next.enabled &&
          Object.entries(bounded).every(([key, value]) => Reflect.get(current.params, key) === value)) continue
      newOps[target.id] = ops.map((op) => op === current ? next : op)
      changedIds.add(target.id)
    }
    if (!changedIds.size) return true
    const resolved = changesTiming ? resolveClipOverlaps(state.clips, newOps, changedIds, state.linkedGroups) : state.clips
    const timelineDuration = changesTiming ? getTimelineDuration(resolved, newOps) : state.timelineDuration
    set({
      operationsByClip: newOps,
      operations: state.selectedClipId ? newOps[state.selectedClipId] : state.operations,
      ...(changesTiming ? {
        clips: resolved, timelineDuration,
        currentTime: clampTimelineTime(state.currentTime, timelineDuration),
        transitions: normalizeTransitions(state.transitions, resolved, newOps),
        audioFades: normalizeAudioFades(state.audioFades, resolved, newOps)
      } : {}),
      ...historyForEdit(state, options)
    })
    return true
  },

  setSpeed: (rate, options) => {
    const { selectedClipId, setClipOperationById } = get()
    if (selectedClipId) setClipOperationById(selectedClipId, 'speed', { rate }, undefined, options)
  },

  setVolume: (percent, options) => {
    const { selectedClipId, setClipOperationById } = get()
    if (selectedClipId) setClipOperationById(selectedClipId, 'volume', { percent }, undefined, options)
  },

  setPitch: (percent, options) => {
    const { selectedClipId, setClipOperationById } = get()
    if (selectedClipId) setClipOperationById(selectedClipId, 'pitch', { percent }, undefined, options)
  },

  setTransform: (params, options) => {
    const { selectedClipId, setClipOperationById } = get()
    if (selectedClipId) setClipOperationById(selectedClipId, 'transform', {
      ...params,
      ...(params.x !== undefined && { x: clampNumber(params.x, -2000, 2000) }),
      ...(params.y !== undefined && { y: clampNumber(params.y, -2000, 2000) })
    }, undefined, options)
  },

  setFade: (params, options) => {
    const { selectedClipId, setClipOperationById } = get()
    if (selectedClipId) setClipOperationById(selectedClipId, 'fade', params, undefined, options)
  },

  addTransitionBetweenClips: (type, leftId, rightId, duration, options) => {
    const state = get()
    if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) return null
    const cut = findTransitionCut(state.clips, state.operationsByClip, leftId, rightId)
    return cut && applyTransitionToCut(type, cut, duration, options)
  },

  addTransitionAtTime: (type, time, trackIndex) => {
    const state = get()
    const cut = findTransitionPair(state.clips, state.operationsByClip, time, trackIndex)
    if (!cut) {
      get().showToast(
        translate(
          '这里只能放置在同一视频轨上、首尾紧贴的剪辑点',
          'Transitions require a touching cut between clips on the same video track'
        ),
        'info'
      )
      return false
    }
    return !!applyTransitionToCut(type, cut)
  },

  applyTransition: (type) => {
    const state = get()
    if (state.selectedTransitionId) {
      const selected = state.transitions.find((transition) => transition.id === state.selectedTransitionId)
      if (selected) {
        set((latest) => ({
          transitions: latest.transitions.map((transition) =>
            transition.id === selected.id ? { ...transition, type } : transition
          ),
          historyPast: appendHistory(latest.historyPast, takeSnapshot(latest)),
          historyFuture: []
        }))
        get().showToast(translate('已切换所选转场效果', 'Selected transition effect changed'), 'success')
        return true
      }
    }

    const cuts = getEligibleTransitionCuts(state.clips, state.operationsByClip)
    const selectedClip = state.selectedClipId
      ? state.clips.find((clip) => clip.id === state.selectedClipId && clip.track === 'video')
      : null
    const selectionCuts = selectedClip
      ? cuts.filter((cut) => cut.left.id === selectedClip.id || cut.right.id === selectedClip.id)
      : []
    const candidates = selectionCuts.length > 0
      ? selectionCuts
      : cuts.filter((cut) => Math.abs(cut.boundary - state.currentTime) <= MAX_TRANSITION_DROP_DISTANCE)
    const cut = candidates.sort(
      (a, b) => Math.abs(a.boundary - state.currentTime) - Math.abs(b.boundary - state.currentTime)
    )[0]
    if (!cut) {
      get().showToast(
        translate(
          '先选择剪辑点旁的片段，或将播放头放到同轨相邻片段的剪辑点',
          'Select a clip beside a cut, or move the playhead to a touching same-track cut'
        ),
        'info'
      )
      return false
    }
    return !!applyTransitionToCut(type, cut)
  },

  updateTransition: (id, patch, options) =>
    set((state) => {
      const target = state.transitions.find((item) => item.id === id)
      if (!target) return state
      const historyPast = historyPastForEdit(state, options)
      const transitions = normalizeTransitions(
        state.transitions.map((item) => (item.id === id ? { ...item, ...patch } : item)),
        state.clips,
        state.operationsByClip,
        { editedTransitionId: id, preserveNeighborDurations: true }
      )
      return {
        transitions,
        historyPast,
        historyFuture: options?.recordHistory === false ? state.historyFuture : []
      }
    }),

  deleteTransition: (id, options) =>
    set((state) => {
      if (!state.transitions.some((item) => item.id === id)) return state
      return {
        transitions: state.transitions.filter((item) => item.id !== id),
        selectedTransitionId: state.selectedTransitionId === id ? null : state.selectedTransitionId,
        ...historyForEdit(state, options)
      }
    }),

  addAudioFade: (kind) => {
    const state = get()
    const id = getLinkedAudioClipId(state.clips, state.linkedGroups, state.selectedClipId)
    if (!id || !state.clips.some((item) => item.id === id && item.track === 'audio')) {
      state.showToast(translate('请选择一个音频片段添加淡入或淡出', 'Select an audio clip to add a fade in or fade out'), 'info')
      return false
    }
    return !!state.addAudioFadeForClip(id, kind)
  },

  addAudioFadeForClip: (clipId, kind, duration, options) => {
    const state = get()
    if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) return null
    const id = getLinkedAudioClipId(state.clips, state.linkedGroups, clipId)
    const clip = state.clips.find((item) => item.id === id)
    if (!clip) return null
    const fade = clampAudioFade(makeDefaultAudioFade(kind, clip, state.operationsByClip, duration), state.clips, state.operationsByClip)
    if (!fade || !isAudioFadeSegment(fade)) return null
    const existing = state.audioFades.find((item) => item.clipId === id && item.kind === kind)
    if (existing) fade.id = existing.id
    set({
      audioFades: existing ? state.audioFades.map((item) => item === existing ? fade : item) : [...state.audioFades, fade],
      ...historyForEdit(state, options)
    })
    return fade
  },

  updateAudioFade: (id, patch, options) =>
    set((state) => {
      const target = state.audioFades.find((item) => item.id === id)
      if (!target) return state
      const historyPast = historyPastForEdit(state, options)
      const audioFades = state.audioFades
        .map((item) => (item.id === id ? { ...item, ...patch } : item))
        .map((item) => clampAudioFade(item, state.clips, state.operationsByClip))
        .filter((item): item is AudioFadeSegment => !!item)
      return {
        audioFades,
        historyPast,
        historyFuture: options?.recordHistory === false ? state.historyFuture : []
      }
    }),

  deleteAudioFade: (id, options) =>
    set((state) => {
      if (!state.audioFades.some((item) => item.id === id)) return state
      return {
        audioFades: state.audioFades.filter((item) => item.id !== id),
        ...historyForEdit(state, options)
      }
    }),

  setProjectSettings: (settings, options) =>
    set((state) => {
      const historyPast = historyPastForEdit(state, options)
      return {
        projectSettings: normalizeProjectSettings({
          ...state.projectSettings,
          ...settings,
          canvas: {
            ...state.projectSettings.canvas,
            ...(settings.canvas || {})
          }
        }),
        historyPast,
        historyFuture: options?.recordHistory === false ? state.historyFuture : []
      }
    }),

  toggleOperation: (type, enabled) => {
    const state = get()
    if (!state.selectedClipId) return
    const operation = state.operations.find(op => op.type === type)
    if (operation) state.setClipOperationById(state.selectedClipId, operation.type, {}, enabled)
  },

  undo: () =>
    set((state) => {
      if (state.historyPast.length === 0) return state
      const prev = state.historyPast[state.historyPast.length - 1]
      const rest = state.historyPast.slice(0, -1)
      const future = [takeSnapshot(state), ...state.historyFuture].slice(0, HISTORY_LIMIT)
      return {
        ...applySnapshot(state, prev),
        historyPast: rest,
        historyFuture: future
      }
    }),

  redo: () =>
    set((state) => {
      if (state.historyFuture.length === 0) return state
      const next = state.historyFuture[0]
      const rest = state.historyFuture.slice(1)
      const past = appendHistory(state.historyPast, takeSnapshot(state))
      return {
        ...applySnapshot(state, next),
        historyPast: past,
        historyFuture: rest
      }
    }),

  beginHistoryTransaction: () => {
    if (pendingHistoryTransaction) return false
    const before = get()
    pendingHistoryTransaction = { snapshot: takeSnapshot(before), before, title: document.title }
    return true
  },

  commitHistoryTransaction: (options) =>
    set((state) => {
      if (!pendingHistoryTransaction) return state
      const { snapshot: baseSnapshot, before } = pendingHistoryTransaction
      pendingHistoryTransaction = null
      if (options?.recordHistory === false || state === before) return state
      if (snapshotsEqual(baseSnapshot, takeSnapshot(state))) {
        return before.documentRevision === state.documentRevision ? state : {
          projectDirty: before.projectDirty, documentRevision: before.documentRevision
        }
      }
      return {
        historyPast: appendHistory(state.historyPast, baseSnapshot),
        historyFuture: []
      }
    }),

  rollbackHistoryTransaction: () => {
    if (!pendingHistoryTransaction) return
    const { snapshot, before, title } = pendingHistoryTransaction
    pendingHistoryTransaction = null
    const state = get()
    if (state === before) return
    if (state.toast !== before.toast) {
      cancelToastTimer()
      if (before.toast) {
        const { message, type, action } = before.toast
        get().showToast(message, type, action)
      }
    }
    set({
      ...applySnapshot(state, snapshot),
      projectDirty: before.projectDirty, documentRevision: before.documentRevision,
      historyPast: before.historyPast, historyFuture: before.historyFuture,
      sourceFile: before.sourceFile, mediaInfo: before.mediaInfo, duration: before.duration,
      operations: before.selectedClipId ? snapshot.operationsByClip[before.selectedClipId] ?? before.operations : before.operations,
      playing: before.playing, toast: before.toast
    })
    document.title = title
  },

  setExporting: (exporting) =>
    set({ exporting, exportProgress: exporting ? null : get().exportProgress }),
  setExportProgress: (exportProgress) => set({ exportProgress }),

  showToast: (message, type = 'info', action) => {
    cancelToastTimer()
    set({ toast: { message, type, action } })
    toastTimer = setTimeout(() => {
      toastTimer = null
      set({ toast: null })
    }, action ? 8000 : 3500)
  },
  clearToast: () => {
    cancelToastTimer()
    set({ toast: null })
  },
  clearError: () => set({ error: null }),

  saveProject: (options) => persistProject(false, options?.signal),
  saveProjectAs: () => persistProject(true),

  openProject: async () => {
    try {
      if (!commitProjectDrafts()) return false
      const before = get()
      const filePath = await window.api.showProjectOpenDialog()
      if (!filePath || before.documentId !== get().documentId) return false
      return get().openProjectFromPath(filePath)
    } catch (error) {
      get().showToast(translate(
        `项目打开失败：${error instanceof Error ? error.message : '未知错误'}`,
        `Could not open project: ${error instanceof Error ? error.message : 'Unknown error'}`
      ), 'error')
      return false
    }
  },

  openProjectFromPath: path => loader.load(path),

  refreshRecentProjects: async () => {
    try {
      const recentProjects = await window.api.getRecentProjects()
      set({ recentProjects })
    } catch (error) {
      console.error('Failed to refresh recent projects:', error)
    }
  },

  removeRecentProject: async (filePath) => {
    try {
      const recentProjects = await window.api.removeRecentProject(filePath)
      set({ recentProjects })
    } catch (error) {
      get().showToast(error instanceof Error ? error.message : translate('移除最近项目失败', 'Could not remove recent project'), 'error')
    }
  },

  restoreProjectData: (data, filePath = null) => {
    loader.cancel()
    documentGeneration++
    pendingHistoryTransaction = null
    const normalized = normalizeProjectData(structuredClone(data))
    const selectedClipId = normalized.clips[0]?.id ?? null
    const selectedClip = getSelectedClip(normalized.clips, selectedClipId)
    const mediaDuration = getTimelineDuration(normalized.clips, normalized.operationsByClip)
    const timelineDuration = normalized.subtitles?.reduce((end, c) => Math.max(end, c.endTime), mediaDuration) ?? mediaDuration
    set({
      clips: normalized.clips,
      documentId: uid(),
      ...restoreCaptions(normalized),
      subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE, ...normalized.subtitleStyle },
      selectedSubtitleId: null,
      transitions: normalized.transitions || [],
      selectedTransitionId: null,
      audioFades: normalized.audioFades || [],
      selectedClipId,
      selectedClipIds: selectedClipId ? [selectedClipId] : [],
      lastSelectedClipId: selectedClipId,
      linkedGroups: normalized.linkedGroups,
      clipboard: null,
      historyPast: [],
      historyFuture: [],
      timelineDuration,
      videoTrackCount: normalized.videoTrackCount,
      audioTrackCount: normalized.audioTrackCount,
      projectSettings: normalized.projectSettings,
      projectFilePath: filePath,
      projectDirty: false,
      documentRevision: 0,
      sourceFile: selectedClip?.filePath ?? null,
      mediaInfo: selectedClip?.mediaInfo ?? null,
      loading: false,
      loadingProject: false,
      error: null,
      operations: selectedClip ? (normalized.operationsByClip[selectedClip.id] || []) : [],
      operationsByClip: normalized.operationsByClip,
      currentTime: clampTimelineTime(normalized.currentTime, timelineDuration),
      playing: false,
      duration: selectedClip?.duration ?? 0,
      exporting: false,
      exportProgress: null,
      merging: false,
      missingMediaPaths: [],
      autosaveReady: false
    })
    setDocumentTitle(selectedClip?.filePath ?? null, normalized.clips.length)
  },

  recoverAutosave: data => loader.load(null, data),

  relinkMissingMedia: async () => {
    if (!commitProjectDrafts()) return false
    const currentState = get()
    const oldPath = currentState.missingMediaPaths[0]
    if (!oldPath) return false
    const affectedClips = currentState.clips.filter((clip) => clip.filePath === oldPath)
    if (affectedClips.length === 0) {
      set({ missingMediaPaths: currentState.missingMediaPaths.filter((item) => item !== oldPath) })
      return false
    }
    const replacement = await window.api.openFile()
    if (!replacement || get().documentId !== currentState.documentId) return false
    const result = await window.api.getMediaInfo(replacement)
    if (get().documentId !== currentState.documentId || get().loadingProject || !commitProjectDrafts()) return false
    if (get().documentRevision !== currentState.documentRevision) {
      get().showToast(translate('重新定位期间项目已变化，请重试', 'The project changed while relinking. Try again.'), 'info')
      return false
    }
    if (!result.success || !result.data) {
      get().showToast(translate(`素材重新定位失败：${result.error || '无法读取文件'}`, `Media relink failed: ${result.error || 'Could not read file'}`), 'error')
      return false
    }
    const replacementInfo = result.data
    if (affectedClips.some((clip) => clip.track === 'video') && !replacementInfo.hasVideo) {
      get().showToast(translate('所选文件不包含原片段需要的视频流', 'The selected file does not contain the required video stream'), 'error')
      return false
    }
    if (affectedClips.some((clip) => clip.track === 'audio') && !replacementInfo.hasAudio) {
      get().showToast(translate('所选文件不包含原片段需要的音频流', 'The selected file does not contain the required audio stream'), 'error')
      return false
    }
    if (affectedClips.some(c => getClipTimelineRange(c, currentState.operationsByClip).trimStart >= replacementInfo.duration)) {
      get().showToast(translate('替代素材过短，无法保留原有剪辑点', 'Replacement media is too short for the existing cuts'), 'error')
      return false
    }
    if (affectedClips.some(clip => {
      const crop = activeCrop(currentState.operationsByClip[clip.id])
      return crop && !cropFits(crop, replacementInfo)
    })) {
      get().showToast(translate('替代素材无法容纳原裁切区域，请先重置裁切', 'The crop exceeds the replacement frame. Reset the crop first.'), 'error')
      return false
    }
    const affectedIds = new Set(affectedClips.map((clip) => clip.id))
    set((state) => {
      const clips = state.clips.map((clip) => {
        if (clip.filePath !== oldPath) return clip
        const duration = replacementInfo.duration
        return {
          ...clip,
          filePath: replacement,
          duration,
          trimBoundStart: clip.trimBoundStart ?? 0,
          trimBoundEnd: Math.min(clip.trimBoundEnd ?? clip.duration, duration),
          mediaInfo: replacementInfo
        }
      })
      const operationsByClip = { ...state.operationsByClip }
      clips.forEach((clip) => {
        if (!affectedIds.has(clip.id)) return
        const { min, max } = getClipTrimBounds(clip)
        operationsByClip[clip.id] = (operationsByClip[clip.id] || createDefaultOperations(clip.duration))
          .filter(op => op.type !== 'crop' || op.enabled || cropFits(op.params as CropParams, replacementInfo))
          .map((operation) =>
            operation.type === 'trim'
              ? {
                  ...operation,
                  params: {
                    startTime: clampNumber((operation.params as TrimParams).startTime, min, max),
                    endTime: clampNumber((operation.params as TrimParams).endTime, min, max)
                  }
                }
              : operation
          )
      })
      const timelineDuration = getTimelineDuration(clips, operationsByClip)
      return {
        clips,
        operationsByClip,
        missingMediaPaths: state.missingMediaPaths.filter((item) => item !== oldPath),
        timelineDuration,
        currentTime: state.subtitles.length ? state.currentTime : clampTimelineTime(state.currentTime, timelineDuration),
        transitions: normalizeTransitions(state.transitions, clips, operationsByClip),
        audioFades: normalizeAudioFades(state.audioFades, clips, operationsByClip),
        sourceFile: state.sourceFile === oldPath ? replacement : state.sourceFile,
        mediaInfo: state.sourceFile === oldPath ? replacementInfo : state.mediaInfo,
        duration: state.sourceFile === oldPath ? replacementInfo.duration : state.duration,
        operations: state.selectedClipId ? (operationsByClip[state.selectedClipId] || state.operations) : state.operations,
        historyPast: appendHistory(state.historyPast, takeSnapshot(state)),
        historyFuture: []
      }
    })
    const playback = await preparePlayback(replacement).catch(() => ({ success: false }))
    const isReplacement = (clip: TimelineClip) => affectedIds.has(clip.id) && clip.filePath === replacement
    if (get().documentId !== currentState.documentId || !get().clips.some(isReplacement)) return false
    set((state) => {
      const clips = state.clips.map((clip) => isReplacement(clip)
        ? { ...clip, mediaInfo: applyPlaybackResult(clip.mediaInfo, replacement, playback) }
        : clip)
      const selected = clips.find((clip) => clip.id === state.selectedClipId)
      return {
        clips,
        mediaInfo: selected && affectedIds.has(selected.id) ? selected.mediaInfo : state.mediaInfo,
        projectDirty: state.projectDirty
      }
    })
    if (!playback.success) get().showToast(translate('素材已定位，但兼容代理生成失败', 'Media relinked, but compatible proxy generation failed'), 'error')
    else get().showToast(translate('素材已重新定位', 'Media relinked'), 'success')
    return true
  },

  buildProjectData: () => buildProjectData(get()),

  autosaveNow: async () => {
    const state = get()
    const generation = documentGeneration
    const result = await window.api.saveAutosave(buildProjectData(state))
    if (!result.success) throw new Error(result.error || translate('自动保存失败', 'Autosave failed'))
    if (generation === documentGeneration && state.documentRevision === get().documentRevision) set({ autosaveReady: true })
  },

  clearAutosave: async () => {
    const generation = documentGeneration
    const result = await window.api.clearAutosave()
    if (!result.success) throw new Error(result.error || translate('清除自动保存失败', 'Could not clear autosave'))
    if (generation === documentGeneration) set({ autosaveReady: false })
  },

  markProjectDirty: () => set({ projectDirty: true }),

  getClipTrim: (clipId: string) => {
    const { clips, operationsByClip } = get()
    const clip = clips.find((c) => c.id === clipId)
    if (!clip) return { trimStart: 0, trimEnd: 0 }
    return getClipTrimValues(clip, operationsByClip)
  },

  getAudioOperationsForSelection: () => {
    const { clips, linkedGroups, selectedClipId, operationsByClip, operations } = get()
    const targetId = getLinkedAudioClipId(clips, linkedGroups, selectedClipId)
    if (!targetId) return EMPTY_MEDIA_OPERATIONS
    if (targetId === selectedClipId) return operations
    return operationsByClip[targetId] || EMPTY_MEDIA_OPERATIONS
  },

  getMergeSelectionState: () => {
    const { clips, selectedClipIds } = get()
    const meta = getMergeSelectionMeta(clips, selectedClipIds)
    return {
      canMerge: meta.canMerge,
      disabledReason: meta.disabledReason,
      logicalSelectionCount: meta.logicalSelectionCount,
      hasVideoSelection: meta.hasVideoSelection,
      hasAudioSelection: meta.hasAudioSelection
    }
  },

  reset: () => {
    loader.cancel()
    documentGeneration++
    pendingHistoryTransaction = null
    cancelToastTimer()
    set({
      documentId: uid(),
      boundSubtitleSources: [],
      subtitles: [],
      subtitleStyle: { ...DEFAULT_SUBTITLE_STYLE },
      selectedSubtitleId: null,
      clips: [],
      transitions: [],
      audioFades: [],
      selectedTransitionId: null,
      selectedClipId: null,
      selectedClipIds: [],
      lastSelectedClipId: null,
      linkedGroups: {},
      clipboard: null,
      historyPast: [],
      historyFuture: [],
      timelineDuration: 0,
      videoTrackCount: 2,
      audioTrackCount: 2,
      projectSettings: createDefaultProjectSettings(),
      projectFilePath: null,
      projectDirty: false,
      documentRevision: 0,
      sourceFile: null,
      mediaInfo: null,
      loading: false,
      loadingProject: false,
      error: null,
      operations: [],
      operationsByClip: {},
      currentTime: 0,
      playing: false,
      duration: 0,
      exporting: false,
      exportProgress: null,
      merging: false,
      toast: null,
      autosaveReady: false,
      missingMediaPaths: []
    })
    setDocumentTitle(null, 0)
  }
  })
})

export const useProjectStore = createProjectStore()
