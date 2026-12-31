// ============================================================
// TimelineClipBlock — 单个 Clip 块
// 包含：左右边缘裁剪手柄 + 整体拖拽移动 + snap 集成
// ============================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link2, Unlink2 } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import { formatTime, clamp, toMediaUrl } from '../../lib/utils'
import { DRAG_THRESHOLD_PX, HANDLE_WIDTH, hasPassedDragThreshold } from './timeline-constants'
import type { SnapEngine } from './useSnap'
import type {
  TrimParams,
  TimelineClip,
  MediaOperation,
  SpeedParams,
  VolumeParams,
  PitchParams,
  TransformParams
} from '../../../../shared/types'
import { getClipTimelineRange } from '../../../../shared/timeline-utils'
import { usePreferences } from '../../contexts/preferences'

interface TimelineClipBlockProps {
  clip: TimelineClip
  trackTopY: number
  timeToX: (time: number) => number
  pixelsPerSecond: number
  snap: SnapEngine
  containerRect: DOMRect | null
  trackType: 'video' | 'audio'
  trackCount: number
  baseTrackTop: number
  trackHeight: number
  trackGap: number
  onDragStateChange?: (dragging: boolean) => void
  onClipContextMenu?: (clipId: string, x: number, y: number) => void
  clipOperations: MediaOperation[]
  isSelected: boolean
  agentHighlighted?: boolean
  isPrimary: boolean
  isLinked: boolean
  groupClipCount: number
}

type DragMode = 'move' | 'trim-start' | 'trim-end' | null
const DRAG_EPSILON_SECONDS = 0.0001

interface PendingClipMove {
  startTime: number
  trackIndex: number
}

const TimelineClipBlock: React.FC<TimelineClipBlockProps> = ({
  clip,
  trackTopY,
  timeToX,
  pixelsPerSecond,
  snap,
  containerRect,
  trackType,
  trackCount,
  baseTrackTop,
  trackHeight,
  trackGap,
  onDragStateChange,
  onClipContextMenu,
  clipOperations,
  isSelected,
  agentHighlighted,
  isPrimary,
  isLinked,
  groupClipCount
}) => {
  const { t } = usePreferences()
  const { selectClip, moveClip, trimClipEdge, toggleGroupLink, mediaCacheRevision } = useProjectStore(useShallow((state) => ({
    selectClip: state.selectClip,
    moveClip: state.moveClip,
    trimClipEdge: state.trimClipEdge,
    toggleGroupLink: state.toggleGroupLink,
    mediaCacheRevision: state.mediaCacheRevision
  })))
  const operationsByClip = useMemo(() => ({ [clip.id]: clipOperations }), [clip.id, clipOperations])

  const [dragMode, setDragMode] = useState<DragMode>(null)
  const dragStartRef = useRef({
    clientX: 0,
    clientY: 0,
    startTime: 0,
    trackIndex: 0,
    visibleDuration: 0,
    pointerId: -1
  })
  const dragThresholdPassedRef = useRef(false)
  const historyCapturedRef = useRef(false)
  const pendingMoveRef = useRef<PendingClipMove | null>(null)
  const lastAppliedMoveRef = useRef<PendingClipMove | null>(null)
  const moveFrameRef = useRef<number | null>(null)
  const [dragOriginTime, setDragOriginTime] = useState<number | null>(null)
  const [previewUrls, setPreviewUrls] = useState<{ video?: string; audio?: string }>({})
  // Get trim values for this clip
  const ops = clipOperations
  const trimOp = ops?.find((op) => op.type === 'trim')
  const trimParams = trimOp?.params as TrimParams | undefined
  const range = getClipTimelineRange(clip, operationsByClip)
  const trimStart = trimParams?.startTime ?? range.trimStart
  const trimEnd = trimParams?.endTime ?? range.trimEnd
  const visibleDuration = range.visibleDuration

  // Position & size
  const clipX = timeToX(clip.startTime)
  const clipWidth = Math.max(12, visibleDuration * pixelsPerSecond)
  const fileName = clip.filePath.split(/[\\/]/).pop() || 'Clip'

  // Colors
  const isVideo = trackType === 'video'
  const showLinkToggle = groupClipCount > 1 && trackHeight >= 24
  const tone = isVideo ? 'timeline-video' : 'timeline-audio'
  // Ring instead of border so selection never changes the clip's box size.
  const outline = !isSelected
    ? (isVideo ? 'ring-1 ring-inset ring-timeline-video/35' : 'ring-1 ring-inset ring-timeline-audio/35')
    : isPrimary
      ? 'ring-2 ring-inset ring-white shadow-[0_0_0_1px_rgb(var(--accent)),0_0_14px_rgb(var(--accent)/0.55)]'
      : (isVideo ? 'ring-2 ring-inset ring-timeline-video' : 'ring-2 ring-inset ring-timeline-audio')
  const textColor = isSelected ? 'text-white' : 'text-white/85'

  const formatRate = (rate: number): string => {
    const str = rate.toFixed(2).replace(/\.?0+$/, '')
    return `${str}x`
  }

  const buildBadges = (): string[] => {
    const opsForClip = clipOperations
    const speedOp = opsForClip.find((op) => op.type === 'speed' && op.enabled)
    const volumeOp = opsForClip.find((op) => op.type === 'volume' && op.enabled)
    const pitchOp = opsForClip.find((op) => op.type === 'pitch' && op.enabled)
    const transformOp = opsForClip.find((op) => op.type === 'transform' && op.enabled)
    const badges: string[] = []
    if (speedOp) {
      badges.push(t(`速 ${formatRate((speedOp.params as SpeedParams).rate)}`, `Speed ${formatRate((speedOp.params as SpeedParams).rate)}`))
    }
    if (volumeOp) {
      const percent = (volumeOp.params as VolumeParams).percent
      badges.push(t(`音量 ${Math.round(percent)}%`, `Volume ${Math.round(percent)}%`))
    }
    if (pitchOp) {
      const percent = (pitchOp.params as PitchParams).percent
      badges.push(t(`音调 ${Math.round(percent)}%`, `Pitch ${Math.round(percent)}%`))
    }
    if (isVideo && opsForClip.some(op => op.enabled && op.type === 'crop')) badges.push(t('裁切', 'Crop'))
    if (transformOp && isVideo) {
      const transform = transformOp.params as TransformParams
      if (
        transform.fit !== 'contain' ||
        transform.scale !== 1 ||
        transform.x !== 0 ||
        transform.y !== 0 ||
        transform.rotation !== 0 ||
        transform.opacity !== 100 ||
        transform.flipX ||
        transform.flipY
      ) {
        badges.push(t('构图', 'Framing'))
      }
    }
    return badges
  }

  const badges = buildBadges()

  const previewStyle = useMemo(() => {
    const duration = Math.max(0.01, clip.duration)
    const trimmedDuration = Math.max(0.01, trimEnd - trimStart)
    const imageWidth = Math.max(1, clipWidth * (duration / trimmedDuration))
    const shiftPx = (trimStart / duration) * imageWidth
    return {
      backgroundSize: `${imageWidth}px 100%`,
      backgroundPositionX: `${-shiftPx}px`
    }
  }, [clip.duration, trimStart, trimEnd, clipWidth])

  useEffect(() => {
    let cancelled = false
    setPreviewUrls({})
    const load = async (): Promise<void> => {
      if (!window.api?.getTimelinePreview) return
      const options = isVideo
        ? { video: { height: 72, frames: 12 } }
        : { audio: { width: 800, height: 56 } }
      const res = await window.api.getTimelinePreview(clip.filePath, options)
      if (cancelled || !res?.success || !res.data) return
      const next = {
        video: res.data.videoStripPath ? toMediaUrl(res.data.videoStripPath) : undefined,
        audio: res.data.audioWaveformPath ? toMediaUrl(res.data.audioWaveformPath) : undefined
      }
      setPreviewUrls(next)
    }
    void load().catch(() => {})
    return () => {
      cancelled = true
    }
  }, [clip.filePath, isVideo, mediaCacheRevision])

  const flushPendingMove = useCallback((): void => {
    moveFrameRef.current = null
    const pending = pendingMoveRef.current
    pendingMoveRef.current = null
    if (!pending) return
    const recordHistory = !historyCapturedRef.current
    moveClip(clip.id, pending, { recordHistory })
    historyCapturedRef.current = true
    lastAppliedMoveRef.current = pending
  }, [clip.id, moveClip])

  const queueMove = useCallback((pending: PendingClipMove): void => {
    const latest = pendingMoveRef.current || lastAppliedMoveRef.current
    if (
      latest &&
      Math.abs(latest.startTime - pending.startTime) <= DRAG_EPSILON_SECONDS &&
      latest.trackIndex === pending.trackIndex
    ) return
    pendingMoveRef.current = pending
    if (moveFrameRef.current !== null) return
    moveFrameRef.current = requestAnimationFrame(flushPendingMove)
  }, [flushPendingMove])

  useEffect(() => () => {
    if (moveFrameRef.current !== null) cancelAnimationFrame(moveFrameRef.current)
  }, [])

  // Click handler
  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.stopPropagation()
      e.currentTarget.focus({ preventScroll: true })
      const mode = e.shiftKey ? 'range' : (e.ctrlKey || e.metaKey ? 'toggle' : 'single')
      selectClip(clip.id, mode)
    },
    [selectClip, clip.id]
  )

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.focus({ preventScroll: true })
      if (!isSelected) {
        selectClip(clip.id, 'single')
      }
      onClipContextMenu?.(clip.id, e.clientX, e.clientY)
    },
    [clip.id, isSelected, onClipContextMenu, selectClip]
  )

  // Drag start for move
  const handleMoveStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      e.currentTarget.focus({ preventScroll: true })
      if (e.shiftKey || e.ctrlKey || e.metaKey) return
      // Ignore if near edges (trim handles take priority)
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
      const localX = e.clientX - rect.left
      if (localX < HANDLE_WIDTH + 2 || localX > rect.width - HANDLE_WIDTH - 2) return

      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.setPointerCapture(e.pointerId)
      if (!isSelected) {
        selectClip(clip.id, 'single')
      }
      setDragMode('move')
      dragThresholdPassedRef.current = false
      historyCapturedRef.current = false
      pendingMoveRef.current = null
      lastAppliedMoveRef.current = { startTime: clip.startTime, trackIndex: clip.trackIndex }
      dragStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        startTime: clip.startTime,
        trackIndex: clip.trackIndex,
        visibleDuration,
        pointerId: e.pointerId
      }
      setDragOriginTime(clip.startTime)
    },
    [clip.id, clip.startTime, clip.trackIndex, isSelected, selectClip, visibleDuration]
  )

  // Drag start for trim
  const handleTrimStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, edge: 'trim-start' | 'trim-end') => {
      if (e.button !== 0) return
      if (e.shiftKey || e.ctrlKey || e.metaKey) return
      e.preventDefault()
      e.stopPropagation()
      e.currentTarget.closest<HTMLElement>('[data-timeline-clip]')?.focus({ preventScroll: true })
      e.currentTarget.setPointerCapture(e.pointerId)
      if (!isSelected) {
        selectClip(clip.id, 'single')
      }
      setDragMode(edge)
      dragThresholdPassedRef.current = false
      historyCapturedRef.current = false
      dragStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        startTime: clip.startTime,
        trackIndex: clip.trackIndex,
        visibleDuration,
        pointerId: e.pointerId
      }
      setDragOriginTime(clip.startTime)
    },
    [clip.id, clip.startTime, clip.trackIndex, isSelected, selectClip, visibleDuration]
  )

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>): void => {
      if (!dragMode || e.pointerId !== dragStartRef.current.pointerId) return
      const deltaPx = e.clientX - dragStartRef.current.clientX
      const deltaYPx = e.clientY - dragStartRef.current.clientY
      if (!dragThresholdPassedRef.current) {
        if (!hasPassedDragThreshold(deltaPx, deltaYPx, DRAG_THRESHOLD_PX)) return
        dragThresholdPassedRef.current = true
      }
      const deltaSec = deltaPx / pixelsPerSecond

      if (dragMode === 'move') {
        const rawTime = dragStartRef.current.startTime + deltaSec
        const snapped = snap.checkMoveSnap(
          rawTime,
          dragStartRef.current.visibleDuration,
          pixelsPerSecond,
          clip.id
        )
        const newStart = Math.max(0, snapped.time)

        // Calculate track index from mouse Y
        if (containerRect) {
          const y = e.clientY - containerRect.top
          const relativeY = y - baseTrackTop
          let nextTrackIndex = Math.floor(relativeY / (trackHeight + trackGap))
          nextTrackIndex = clamp(nextTrackIndex, 0, Math.max(trackCount - 1, 0))
          queueMove({ startTime: newStart, trackIndex: nextTrackIndex })
        } else {
          queueMove({ startTime: newStart, trackIndex: dragStartRef.current.trackIndex })
        }
      } else if (dragMode === 'trim-start') {
        // Snap the left edge position (timeline time)
        const rawEdgeTime = dragStartRef.current.startTime + deltaSec
        const snapped = snap.checkSnap(rawEdgeTime, pixelsPerSecond, clip.id)
        const deltaTimeline = snapped.time - clip.startTime
        if (Math.abs(deltaTimeline) <= DRAG_EPSILON_SECONDS) return
        const recordHistory = !historyCapturedRef.current
        trimClipEdge(clip.id, 'start', deltaTimeline, { recordHistory })
        historyCapturedRef.current = true
      } else if (dragMode === 'trim-end') {
        const currentVisEnd = clip.startTime + visibleDuration
        const rawEdgeTime = dragStartRef.current.startTime + dragStartRef.current.visibleDuration + deltaSec
        const snapped = snap.checkSnap(rawEdgeTime, pixelsPerSecond, clip.id)
        const deltaTimeline = snapped.time - currentVisEnd
        if (Math.abs(deltaTimeline) <= DRAG_EPSILON_SECONDS) return
        const recordHistory = !historyCapturedRef.current
        trimClipEdge(clip.id, 'end', deltaTimeline, { recordHistory })
        historyCapturedRef.current = true
      }
    }, [
      dragMode, pixelsPerSecond, clip.id, clip.startTime, clip.trackIndex, visibleDuration,
      snap, trimClipEdge, containerRect, baseTrackTop, trackCount,
      trackHeight, trackGap, queueMove
    ])

    const finishPointerDrag = useCallback((e: React.PointerEvent<HTMLDivElement>): void => {
      if (!dragMode || e.pointerId !== dragStartRef.current.pointerId) return
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
      if (moveFrameRef.current !== null) cancelAnimationFrame(moveFrameRef.current)
      flushPendingMove()
      setDragMode(null)
      setDragOriginTime(null)
      historyCapturedRef.current = false
      pendingMoveRef.current = null
      lastAppliedMoveRef.current = null
      dragThresholdPassedRef.current = false
      snap.clearSnapLine()
    }, [dragMode, flushPendingMove, snap])

  useEffect(() => {
    if (!onDragStateChange) return
    onDragStateChange(dragMode !== null)
  }, [dragMode, onDragStateChange])

  const dragDelta = dragMode === 'move'
    ? clip.startTime - dragStartRef.current.startTime
    : 0

  return (
    <div
      role="button"
      tabIndex={0}
      data-timeline-clip
      data-editor-shortcut-surface
      data-selected={isSelected}
      data-primary={isPrimary}
      aria-pressed={isSelected}
      aria-label={t(
        `${isVideo ? '视频' : '音频'}片段 ${fileName}，时长 ${formatTime(visibleDuration)}`,
        `${isVideo ? 'Video' : 'Audio'} clip ${fileName}, duration ${formatTime(visibleDuration)}`
      )}
      data-tone={tone}
      className={`timeline-clip absolute overflow-hidden rounded-[7px] select-none outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent
        ${agentHighlighted ? 'ring-2 ring-accent/80' : outline}
        ${dragMode === 'move' && dragThresholdPassedRef.current ? '-translate-y-0.5 opacity-90 shadow-floating' : ''}
        will-change-transform transition-[transform,box-shadow,opacity] duration-fast hover:brightness-110
      `}
      style={{
        top: trackTopY,
        left: clipX,
        width: clipWidth,
        height: trackHeight,
        zIndex: isPrimary ? 11 : isSelected ? 10 : 5
      }}
      onClick={handleClick}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          selectClip(clip.id, event.shiftKey ? 'range' : 'single')
        }
      }}
      onPointerDown={handleMoveStart}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointerDrag}
      onPointerCancel={finishPointerDrag}
      onContextMenu={handleContextMenu}
    >
      {/* Preview layer */}
      {isVideo && previewUrls.video && (
        <div
          className={`absolute inset-0 pointer-events-none ${isSelected ? 'opacity-80' : 'opacity-60'}`}
          style={{
            backgroundImage: `url("${previewUrls.video}")`,
            backgroundRepeat: 'no-repeat',
            ...previewStyle
          }}
        />
      )}
      {!isVideo && previewUrls.audio && (
        <div
          className="absolute inset-0 opacity-70 pointer-events-none"
          style={{
            backgroundImage: `url("${previewUrls.audio}")`,
            backgroundRepeat: 'no-repeat',
            ...previewStyle
          }}
        />
      )}
      {/* Scrim keeps the title readable over thumbnails and waveforms. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[62%] bg-gradient-to-b from-black/45 to-transparent" />
      {/* Drag origin ghost */}
      {dragMode === 'move' && dragOriginTime !== null && (
        <div
          className="absolute top-0 h-full border border-dashed border-text-muted/40 bg-transparent pointer-events-none"
          style={{
            left: timeToX(dragOriginTime) - clipX,
            width: clipWidth
          }}
        />
      )}
      {/* Link toggle */}
      {showLinkToggle && (
        <button
          type="button"
          aria-pressed={isLinked}
          aria-label={isLinked ? t('取消链接', 'Unlink') : t('链接音画', 'Link audio and video')}
          className={`absolute left-1.5 top-1 z-20 flex h-[18px] w-[18px] items-center justify-center rounded-[5px] pointer-events-auto outline-none focus-visible:ring-2 focus-visible:ring-white
                     ${isLinked
                       ? 'bg-black/35 text-white hover:bg-black/55'
                       : 'bg-warning/90 text-black hover:bg-warning'}`}
          title={isLinked ? t('音画已链接，点击取消链接', 'Audio and video are linked; click to unlink') : t('音画未链接，点击链接', 'Audio and video are unlinked; click to link')}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            toggleGroupLink(clip.groupId)
          }}
        >
          {isLinked ? <Link2 aria-hidden size={11} strokeWidth={2.2} /> : <Unlink2 aria-hidden size={11} strokeWidth={2.2} />}
        </button>
      )}
      {/* Left trim handle */}
      <div
        className="absolute left-0 top-0 bottom-0 z-10 flex cursor-ew-resize items-center justify-start pl-[2px] group"
        style={{ width: HANDLE_WIDTH }}
        onPointerDown={(e) => handleTrimStart(e, 'trim-start')}
      >
        <div className={`w-[3px] rounded-full bg-white transition-opacity ${isSelected ? 'h-[55%] opacity-80' : 'h-[45%] opacity-0'} group-hover:opacity-100`} />
      </div>

      {/* Right trim handle */}
      <div
        className="absolute right-0 top-0 bottom-0 z-10 flex cursor-ew-resize items-center justify-end pr-[2px] group"
        style={{ width: HANDLE_WIDTH }}
        onPointerDown={(e) => handleTrimStart(e, 'trim-end')}
      >
        <div className={`w-[3px] rounded-full bg-white transition-opacity ${isSelected ? 'h-[55%] opacity-80' : 'h-[45%] opacity-0'} group-hover:opacity-100`} />
      </div>

      {/* Clip content */}
      <div
        className={`relative flex h-full overflow-hidden pointer-events-none ${trackHeight >= 34 ? 'items-start pt-1' : 'items-center'}`}
        style={{
          paddingLeft: showLinkToggle ? 29 : trackHeight < 18 ? 5 : 10,
          paddingRight: trackHeight < 18 ? 5 : 10
        }}
      >
        <div className="flex flex-col min-w-0">
          <span
            className={`truncate font-medium ${textColor}`}
            style={{ fontSize: Math.max(6, Math.min(11, trackHeight * 0.36)), lineHeight: trackHeight >= 34 ? '18px' : 1, textShadow: '0 1px 2px rgb(0 0 0 / 0.55)' }}
          >
            {fileName}
          </span>
          {trackHeight >= 28 && (
            <span className="truncate font-mono text-[9px] leading-tight tabular-nums text-white/60" style={{ textShadow: '0 1px 2px rgb(0 0 0 / 0.55)' }}>
              {formatTime(visibleDuration)}
            </span>
          )}
        </div>
      </div>

      {/* Drag delta badge */}
      {dragMode === 'move' && trackHeight >= 22 && (
        <div className="absolute left-1.5 bottom-1 z-20 rounded-[4px] bg-black/55 px-1 py-[1px] font-mono text-[9px] tabular-nums text-white pointer-events-none">
          {dragDelta >= 0 ? '+' : ''}
          {formatTime(Math.abs(dragDelta))}
        </div>
      )}

      {/* Operation badges */}
      {badges.length > 0 && trackHeight >= 24 && (
        <div className="absolute right-1.5 top-1 z-20 flex gap-1 pointer-events-none">
          {badges.map((badge) => (
            <span
              key={badge}
              className="rounded-[4px] bg-black/45 px-1 py-[1px] text-[9px] text-white/90"
            >
              {badge}
            </span>
          ))}
        </div>
      )}

    </div>
  )
}

export default React.memo(TimelineClipBlock)
