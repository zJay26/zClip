// ============================================================
// VideoPreview — 视频/音频预览区域
// 自动识别纯音频文件，展示不同 UI
// ============================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Grid3x3, Maximize, Minimize, Pause, Play, Repeat, SkipBack, SkipForward, Volume1, Volume2, VolumeX } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import { clamp, formatTime, mediaUrlToPath, parseTime, toMediaUrl } from '../../lib/utils'
import { useUiStore } from '../../stores/ui-store'
import { togglePreviewFullscreen } from '../../lib/preview-fullscreen'
import { findActiveSubtitles, fitDefaultCaption } from '@shared/subtitle-utils'
import { activeCrop, type Size } from '@shared/crop'
import { activePrivacy } from '@shared/privacy'
import { getTimelineIndex } from '@shared/timeline-index'
import SourceSurface from './SourceSurface'
import { PrivacyHandle, TitleLayer } from './OverlayHandles'
import {
  getClipTimelineRange,
  timelineTimeToMediaTime
} from '../../../../shared/timeline-utils'
import { Badge, IconButton } from '../ui'
import type {
  CropParams,
  MediaOperation,
  TimelineClip,
  TransformParams,
  TransitionEffectType
} from '../../../../shared/types'
import { translate, usePreferences } from '../../contexts/preferences'
import type {
  VideoBufferClipIds,
  TransitionVideoBufferAssignment,
  VideoBufferIndex
} from '../../hooks/useVideoPlayer'

interface VideoPreviewProps {
  videoBufferRefs: readonly [
    React.RefObject<HTMLVideoElement>,
    React.RefObject<HTMLVideoElement>,
    React.RefObject<HTMLVideoElement>
  ]
  activeVideoBuffer: VideoBufferIndex
  videoBufferClipIds: VideoBufferClipIds
  transitionVideoBuffers: TransitionVideoBufferAssignment | null
  onLoadedMetadata: (index: VideoBufferIndex) => void
  onEnded: (index: VideoBufferIndex) => void
  togglePlay: () => void
  step: (seconds: number) => void
  seekTo: (time: number) => void
}

function getSourceFrameRect(
  canvasWidth: number,
  canvasHeight: number,
  sourceWidth: number,
  sourceHeight: number,
  fit: TransformParams['fit']
): { left: number; top: number; width: number; height: number } {
  if (fit === 'stretch' || sourceWidth <= 0 || sourceHeight <= 0) {
    return { left: 0, top: 0, width: canvasWidth, height: canvasHeight }
  }

  const canvasAspect = canvasWidth / canvasHeight
  const sourceAspect = sourceWidth / sourceHeight
  const useCanvasWidth =
    fit === 'cover'
      ? sourceAspect < canvasAspect
      : sourceAspect > canvasAspect
  const width = useCanvasWidth ? canvasWidth : canvasHeight * sourceAspect
  const height = useCanvasWidth ? canvasWidth / sourceAspect : canvasHeight
  return {
    left: (canvasWidth - width) / 2,
    top: (canvasHeight - height) / 2,
    width,
    height
  }
}

// Scale by source percentages so a lower-resolution proxy uses the same crop.
// Keep the decoder mounted when a buffer swaps roles or the crop changes.
function sourceWindow(crop: CropParams, source: Size): React.CSSProperties {
  return {
    position: 'absolute', objectFit: 'fill', maxWidth: 'none', maxHeight: 'none',
    left: `${-100 * crop.x / crop.width}%`, top: `${-100 * crop.y / crop.height}%`,
    width: `${100 * source.width / crop.width}%`, height: `${100 * source.height / crop.height}%`
  }
}

function FrameLayer({ clip, crop, canvasWidth, canvasHeight, style, children }: {
  clip?: TimelineClip | null
  crop?: CropParams
  canvasWidth: number
  canvasHeight: number
  style: React.CSSProperties
  children: (sourceStyle: React.CSSProperties) => React.ReactNode
}) {
  const frame = crop && getSourceFrameRect(canvasWidth, canvasHeight, crop.width, crop.height,
    style.objectFit === 'cover' ? 'cover' : style.objectFit === 'fill' ? 'stretch' : 'contain')
  const passThrough = { display: 'contents' }
  return <div className="pointer-events-none absolute inset-0 overflow-hidden" style={crop ? style : passThrough}
    data-preview-crop={crop && clip?.id}>
    <div className="absolute overflow-hidden" style={frame ? {
      left: `${100 * frame.left / canvasWidth}%`, top: `${100 * frame.top / canvasHeight}%`,
      width: `${100 * frame.width / canvasWidth}%`, height: `${100 * frame.height / canvasHeight}%`
    } : passThrough}>
      {children(crop && clip ? sourceWindow(crop, clip.mediaInfo) : style)}
    </div>
  </div>
}

type TransitionSide = 'left' | 'right'

const DEFAULT_TRANSFORM: TransformParams = {
  fit: 'contain',
  scale: 1,
  x: 0,
  y: 0,
  rotation: 0,
  opacity: 100,
  flipX: false,
  flipY: false
}

function clampValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function clamp01(value: number): number {
  return clampValue(Number.isFinite(value) ? value : 0, 0, 1)
}

function getClipTransform(
  clip: TimelineClip | null,
  operationsByClip: Record<string, MediaOperation[]>
): TransformParams {
  if (!clip) return DEFAULT_TRANSFORM
  const transformOp = operationsByClip[clip.id]?.find((op) => op.type === 'transform' && op.enabled)
  return {
    ...DEFAULT_TRANSFORM,
    ...(transformOp?.params as Partial<TransformParams> | undefined)
  }
}

function buildVideoLayerStyle(
  transform: TransformParams,
  canvasWidth: number,
  canvasHeight: number,
  opacityMultiplier = 1,
  transformPrefix = ''
): React.CSSProperties {
  const objectFit =
    transform.fit === 'cover' ? 'cover' : transform.fit === 'stretch' ? 'fill' : 'contain'
  const flipX = transform.flipX ? -1 : 1
  const flipY = transform.flipY ? -1 : 1
  const translateX = canvasWidth > 0 ? (transform.x / canvasWidth) * 100 : 0
  const translateY = canvasHeight > 0 ? (transform.y / canvasHeight) * 100 : 0
  const baseTransform = `translate(${translateX}%, ${translateY}%) scale(${transform.scale * flipX}, ${transform.scale * flipY}) rotate(${transform.rotation}deg)`

  return {
    width: '100%',
    height: '100%',
    objectFit,
    opacity: clamp01(transform.opacity / 100) * clamp01(opacityMultiplier),
    transform: `${transformPrefix}${baseTransform}`.trim(),
    transformOrigin: 'center center'
  }
}

function getTransitionLayerOpacity(
  type: TransitionEffectType,
  side: TransitionSide,
  progress: number,
  boundaryProgress: number
): number {
  if (type === 'fadeblack' || type === 'fadewhite') {
    // The matte itself performs the fade. Swap the held edge frames while it
    // is fully opaque instead of fading both video layers a second time.
    return side === 'left'
      ? (progress < boundaryProgress ? 1 : 0)
      : (progress >= boundaryProgress ? 1 : 0)
  }
  if (type === 'crossfade') {
    // The right layer is composited above the left layer. Keeping the left
    // opaque while the right fades in produces a true linear crossfade;
    // fading both layers would leak the canvas background and darken the mix.
    return side === 'left' ? 1 : progress
  }
  return 1
}

function getTransitionMatteStyle(
  type: TransitionEffectType,
  progress: number,
  boundaryProgress: number
): React.CSSProperties | null {
  if (type !== 'fadeblack' && type !== 'fadewhite') return null
  return {
    backgroundColor: type === 'fadewhite' ? '#fff' : '#000',
    opacity: progress <= boundaryProgress
      ? progress / Math.max(0.001, boundaryProgress)
      : (1 - progress) / Math.max(0.001, 1 - boundaryProgress)
  }
}

function getTransitionLayerEffect(
  type: TransitionEffectType,
  side: TransitionSide,
  progress: number
): { clipPath?: string; transformPrefix?: string } {
  if (side !== 'right') return {}
  const hidden = (1 - progress) * 100

  if (type === 'wipeleft') {
    return { clipPath: `inset(0 0 0 ${hidden}%)` }
  }
  if (type === 'wiperight') {
    return { clipPath: `inset(0 ${hidden}% 0 0)` }
  }
  if (type === 'slideleft') {
    return { transformPrefix: `translateX(${hidden}%) ` }
  }
  if (type === 'slideright') {
    return { transformPrefix: `translateX(${-hidden}%) ` }
  }
  return {}
}

function getClipPlaybackPath(clip: TimelineClip): string {
  return clip.mediaInfo.playbackPath || clip.filePath
}

function normalizeMediaSource(value: string): string {
  return mediaUrlToPath(value).replace(/\\/g, '/')
}

function isSameMediaSource(currentSrc: string, expectedSrc: string): boolean {
  if (!currentSrc) return false
  const current = normalizeMediaSource(currentSrc)
  const expected = normalizeMediaSource(expectedSrc)
  return current === expected || current.endsWith(expected)
}

function syncTransitionVideo(
  video: HTMLVideoElement | null,
  clip: TimelineClip,
  mediaTime: number,
  speedRate: number,
  shouldPlay: boolean,
  cleanup: Array<() => void>,
  seekThreshold?: number
): void {
  if (!video) return

  const expectedSrc = toMediaUrl(getClipPlaybackPath(clip))
  const currentSrc = video.currentSrc || video.src || ''
  const sourceChanged = !isSameMediaSource(currentSrc, expectedSrc)
  if (sourceChanged) {
    video.pause()
    video.src = expectedSrc
    video.load()
  }

  video.muted = true
  const speed = Math.max(0.05, speedRate)
  if (video.playbackRate !== speed) {
    video.playbackRate = speed
  }

  const seek = (): void => {
    if (!Number.isFinite(mediaTime)) return
    const threshold = seekThreshold ?? (shouldPlay ? 0.12 : 0.01)
    if (Math.abs(video.currentTime - mediaTime) > threshold) {
      try {
        video.currentTime = mediaTime
      } catch {
        // The media may still be loading. The next sync pass will seek again.
      }
    }
  }

  const updatePlayback = (): void => {
    seek()
    if (shouldPlay) video.play().catch(() => undefined)
    else video.pause()
  }

  if (video.readyState >= 1 && !sourceChanged) {
    updatePlayback()
  } else {
    const handleLoaded = (): void => updatePlayback()
    video.addEventListener('loadedmetadata', handleLoaded, { once: true })
    cleanup.push(() => video.removeEventListener('loadedmetadata', handleLoaded))
  }
}

const PreviewVideoLayer: React.FC<{
  clip: TimelineClip
  operationsByClip: Record<string, MediaOperation[]>
  currentTime: number
  playing: boolean
  canvasWidth: number
  canvasHeight: number
  style: React.CSSProperties
}> = ({ clip, operationsByClip, currentTime, playing, style, canvasWidth, canvasHeight }) => {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const cleanup: Array<() => void> = []
    const range = getClipTimelineRange(clip, operationsByClip)
    syncTransitionVideo(
      ref.current,
      clip,
      timelineTimeToMediaTime(clip, operationsByClip, currentTime),
      range.speedRate,
      playing,
      cleanup
    )
    return () => cleanup.forEach((dispose) => dispose())
  }, [clip, currentTime, operationsByClip, playing])
  const mask = activePrivacy(operationsByClip[clip.id])
  return <FrameLayer clip={clip} crop={activeCrop(operationsByClip[clip.id])} style={style}
    canvasWidth={canvasWidth} canvasHeight={canvasHeight}>{sourceStyle => <>
    {!clip.mediaInfo.isImage && <video ref={ref} className="pointer-events-none absolute inset-0"
      style={mask ? { ...sourceStyle, opacity: 0 } : sourceStyle} muted playsInline aria-hidden="true" />}
    {(mask || clip.mediaInfo.isImage) && <SourceSurface clip={clip} mask={mask} video={ref} style={sourceStyle} />}
  </>}</FrameLayer>
}

/** Current time that turns into a text field on click, so a time can be typed to jump there. */
const TimecodeField: React.FC<{ duration: number; seekTo: (time: number) => void }> = ({ duration, seekTo }) => {
  const { t } = usePreferences()
  const currentTime = useProjectStore((state) => state.currentTime)
  const [text, setText] = useState<string | null>(null)

  const commit = (): void => {
    const parsed = text === null ? null : parseTime(text.trim())
    if (parsed !== null) seekTo(clamp(parsed, 0, duration))
    setText(null)
  }

  if (text === null) {
    return (
      <button
        type="button"
        className="rounded-xs px-1.5 py-0.5 font-mono text-[13px] font-medium tabular-nums text-text-primary outline-none transition-colors hover:bg-panel-hover focus-visible:ring-2 focus-visible:ring-accent"
        title={t('点击输入时间并跳转', 'Click to type a time and jump there')}
        aria-label={t(`当前时间 ${formatTime(currentTime)}，点击输入时间跳转`, `Current time ${formatTime(currentTime)}; click to jump to a time`)}
        onClick={() => setText(formatTime(currentTime))}
      >
        {formatTime(currentTime)}
      </button>
    )
  }
  return (
    <input
      autoFocus
      aria-label={t('跳转到时间', 'Jump to time')}
      className="ui-input h-7 min-h-7 w-[84px] px-1.5 py-0 font-mono text-[13px] tabular-nums"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          event.stopPropagation()
          setText(null)
        }
      }}
    />
  )
}

const VideoPreview: React.FC<VideoPreviewProps> = ({
  videoBufferRefs,
  activeVideoBuffer,
  videoBufferClipIds,
  transitionVideoBuffers,
  onLoadedMetadata,
  onEnded,
  togglePlay,
  step,
  seekTo
}) => {
  const { t } = usePreferences()
  const { loop, muted, previewVolume, showGuides, toggleLoop, toggleMuted, toggleGuides, setPreviewVolume } = useUiStore()
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => {
    const update = (): void => setFullscreen(document.fullscreenElement !== null)
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])
  const {
    playing,
    currentTime,
    timelineDuration,
    clips,
    operationsByClip,
    transitions,
    projectSettings,
    subtitles, subtitleStyle: captionStyle,
    selectedClipId,
    showToast,
    activateClip,
    setTransform,
    beginHistoryTransaction,
    commitHistoryTransaction
  } = useProjectStore(useShallow((state) => ({
    playing: state.playing,
    currentTime: state.currentTime,
    timelineDuration: state.timelineDuration,
    clips: state.clips,
    operationsByClip: state.operationsByClip,
    transitions: state.transitions,
    projectSettings: state.projectSettings,
    subtitles: state.subtitles, subtitleStyle: state.subtitleStyle,
    selectedClipId: state.selectedClipId,
    showToast: state.showToast,
    activateClip: state.activateClip,
    setTransform: state.setTransform,
    beginHistoryTransaction: state.beginHistoryTransaction,
    commitHistoryTransaction: state.commitHistoryTransaction
  })))

  const canvasRef = useRef<HTMLDivElement>(null)
  const transformDragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    transformX: number
    transformY: number
  } | null>(null)

  const timeline = getTimelineIndex(clips, operationsByClip, transitions)
  const activeVideoLayers = timeline.videosAt(currentTime)
  const activeVideoClip = activeVideoLayers[activeVideoLayers.length - 1] ?? null
  const currentCrop = activeVideoClip && activeCrop(operationsByClip[activeVideoClip.id])
  const currentMask = activeVideoClip && activePrivacy(operationsByClip[activeVideoClip.id])
  const timing = timeline.activeTransition(currentTime)
  const activeTransitionPreview = timing && {
    ...timing, progress: clamp01((currentTime - timing.start) / timing.duration)
  }

  const previewSourceClip = activeVideoClip ?? activeTransitionPreview?.left ?? null
  const sourceFile = previewSourceClip?.filePath ?? null
  const mediaInfo = previewSourceClip?.mediaInfo ?? null
  const pixelFormat = mediaInfo?.pixelFormat || ''
  const playbackProxyFailed = mediaInfo?.playbackProxyFailed
  const isLikelyUnsupported = Boolean(
    mediaInfo?.hasVideo && !mediaInfo.isImage &&
    pixelFormat &&
    !['yuv420p', 'yuvj420p', 'nv12', 'p010le', 'yuv420p10le'].includes(pixelFormat)
  )

  const sourceCanvasClip = useMemo(() => clips
    .filter((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo)
    .sort((a, b) => a.startTime - b.startTime || a.trackIndex - b.trackIndex || a.id.localeCompare(b.id))[0] ?? null,
  [clips])
  const canvasWidth = projectSettings.canvas.preset === 'source' && sourceCanvasClip?.mediaInfo.width
    ? sourceCanvasClip.mediaInfo.width
    : projectSettings.canvas.width
  const canvasHeight = projectSettings.canvas.preset === 'source' && sourceCanvasClip?.mediaInfo.height
    ? sourceCanvasClip.mediaInfo.height
    : projectSettings.canvas.height
  const supportingVideoLayers = activeVideoLayers.filter((clip) => clip.id !== activeVideoClip?.id)

  const hasActiveVideoClip = !!activeVideoClip
  const hasTransitionPreview = !!activeTransitionPreview
  const videoLayerZ = (clip: TimelineClip | null): number => {
    if (!clip) return 1
    return Math.max(1, (activeVideoLayers.findIndex((item) => item.id === clip.id) + 1) * 3)
  }
  const transitionLayerClip = activeTransitionPreview
    ? (currentTime < activeTransitionPreview.boundary
        ? activeTransitionPreview.left
        : activeTransitionPreview.right)
    : null
  const transitionLayerZ = videoLayerZ(transitionLayerClip)
  const transform = getClipTransform(activeVideoClip, operationsByClip)
  const finishTransformDrag = useCallback(() => {
    if (!transformDragRef.current) return
    transformDragRef.current = null
    commitHistoryTransaction()
  }, [commitHistoryTransaction])

  useEffect(() => () => finishTransformDrag(), [finishTransformDrag])

  const beginTransformDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!activeVideoClip || activeTransitionPreview || event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    activateClip(activeVideoClip.id)
    beginHistoryTransaction()
    transformDragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      transformX: transform.x,
      transformY: transform.y
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }, [activateClip, activeTransitionPreview, activeVideoClip, beginHistoryTransaction, transform.x, transform.y])

  const moveTransformDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = transformDragRef.current
    const rect = canvasRef.current?.getBoundingClientRect()
    if (!drag || drag.pointerId !== event.pointerId || !rect || rect.width <= 0 || rect.height <= 0) return
    event.preventDefault()
    setTransform({
      x: Math.round(drag.transformX + (event.clientX - drag.startX) * canvasWidth / rect.width),
      y: Math.round(drag.transformY + (event.clientY - drag.startY) * canvasHeight / rect.height)
    }, { recordHistory: false })
  }, [canvasHeight, canvasWidth, setTransform])
  const mainVideoStyle = buildVideoLayerStyle(
    transform,
    canvasWidth,
    canvasHeight
  )
  mainVideoStyle.zIndex = videoLayerZ(activeVideoClip)
  const transitionLeftTransform = getClipTransform(activeTransitionPreview?.left ?? null, operationsByClip)
  const transitionRightTransform = getClipTransform(activeTransitionPreview?.right ?? null, operationsByClip)
  const rightTransitionEffect = activeTransitionPreview
    ? getTransitionLayerEffect(
        activeTransitionPreview.transition.type,
        'right',
        activeTransitionPreview.progress
      )
    : {}
  const transitionLeftVideoStyle: React.CSSProperties | undefined = activeTransitionPreview
    ? {
        ...buildVideoLayerStyle(
          transitionLeftTransform,
          canvasWidth,
          canvasHeight,
          getTransitionLayerOpacity(
            activeTransitionPreview.transition.type,
            'left',
            activeTransitionPreview.progress,
            activeTransitionPreview.boundaryProgress
          )
        ),
        zIndex: transitionLayerZ,
        willChange: 'opacity, transform'
      }
    : undefined
  const transitionRightVideoStyle: React.CSSProperties | undefined = activeTransitionPreview
    ? {
        ...buildVideoLayerStyle(
          transitionRightTransform,
          canvasWidth,
          canvasHeight,
          getTransitionLayerOpacity(
            activeTransitionPreview.transition.type,
            'right',
            activeTransitionPreview.progress,
            activeTransitionPreview.boundaryProgress
          ),
          rightTransitionEffect.transformPrefix
        ),
        clipPath: rightTransitionEffect.clipPath,
        zIndex: transitionLayerZ + 1,
        willChange: 'opacity, transform, clip-path'
      }
    : undefined
  const transitionMatteStyle = activeTransitionPreview
    ? getTransitionMatteStyle(
        activeTransitionPreview.transition.type,
        activeTransitionPreview.progress,
        activeTransitionPreview.boundaryProgress
      )
    : null
  const activeTransitionBuffers = activeTransitionPreview &&
    transitionVideoBuffers?.transitionId === activeTransitionPreview.transition.id
    ? transitionVideoBuffers
    : null
  const mappedMainBufferIndex = activeVideoClip
    ? videoBufferClipIds.findIndex((clipId) => clipId === activeVideoClip.id)
    : -1
  const visualMainBuffer = mappedMainBufferIndex >= 0
    ? mappedMainBufferIndex as VideoBufferIndex
    : activeVideoBuffer
  const hiddenVideoStyle: React.CSSProperties = {
    ...mainVideoStyle,
    opacity: 0,
    pointerEvents: 'none',
    // Opacity keeps the standby buffer in Chromium's compositor/decode path.
    // visibility:hidden can defer its first painted frame until it becomes a
    // transition layer, which looks like the incoming clip suddenly appears
    // halfway through a crossfade.
    willChange: 'opacity, transform'
  }
  const getVideoBufferPresentation = (index: VideoBufferIndex): {
    role: 'main' | 'transition-left' | 'transition-right' | 'standby'
    style: React.CSSProperties
  } => {
    if (activeTransitionBuffers?.leftIndex === index && transitionLeftVideoStyle) {
      return { role: 'transition-left', style: transitionLeftVideoStyle }
    }
    if (activeTransitionBuffers?.rightIndex === index && transitionRightVideoStyle) {
      return { role: 'transition-right', style: transitionRightVideoStyle }
    }
    if (index === visualMainBuffer && activeVideoClip) {
      return { role: 'main', style: mainVideoStyle }
    }
    return { role: 'standby', style: hiddenVideoStyle }
  }
  const hasVideoBuffers = sourceCanvasClip !== null
  const canvasStyle: React.CSSProperties = {
    // Keep track layers and draggable overlays beneath dialogs, even on high-numbered tracks.
    isolation: 'isolate',
    aspectRatio: `${canvasWidth} / ${canvasHeight}`,
    backgroundColor: projectSettings.canvas.backgroundColor,
    height: '100%',
    width: 'auto',
    maxWidth: '100%',
    maxHeight: '100%',
    borderRadius: 3,
    boxShadow: '0 0 0 1px rgb(255 255 255 / 0.1), 0 14px 40px rgb(0 0 0 / 0.45)'
  }
  const previewStageStyle: React.CSSProperties = {
    backgroundColor: 'rgb(var(--canvas-bg))',
    backgroundImage:
      'linear-gradient(45deg, rgb(var(--text-primary) / 0.028) 25%, transparent 25%), linear-gradient(-45deg, rgb(var(--text-primary) / 0.028) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgb(var(--text-primary) / 0.028) 75%), linear-gradient(-45deg, transparent 75%, rgb(var(--text-primary) / 0.028) 75%)',
    backgroundPosition: '0 0, 0 12px, 12px -12px, -12px 0px',
    backgroundSize: '24px 24px'
  }
  const sourceFrameRect = getSourceFrameRect(
    canvasWidth,
    canvasHeight,
    currentCrop?.width || mediaInfo?.width || canvasWidth,
    currentCrop?.height || mediaInfo?.height || canvasHeight,
    transform.fit
  )
  const sourceFrameStyle: React.CSSProperties = {
    left: `${(sourceFrameRect.left / canvasWidth) * 100}%`,
    top: `${(sourceFrameRect.top / canvasHeight) * 100}%`,
    width: `${(sourceFrameRect.width / canvasWidth) * 100}%`,
    height: `${(sourceFrameRect.height / canvasHeight) * 100}%`,
    border: selectedClipId === activeVideoClip?.id ? '1.5px solid rgb(var(--accent))' : '1px dashed rgb(255 255 255 / 0.45)',
    boxShadow: selectedClipId === activeVideoClip?.id ? '0 0 0 1px rgb(0 0 0 / 0.5)' : '0 0 0 1px rgb(0 0 0 / 0.55)'
  }
  const iconProps = { size: 15, strokeWidth: 1.75 } as const
  const volumePercent = Math.round((muted ? 0 : previewVolume) * 100)
  const VolumeIcon = volumePercent === 0 ? VolumeX : volumePercent < 50 ? Volume1 : Volume2
  const playbackControls = (
    <div className="grid h-12 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-t border-border-subtle px-2.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <TimecodeField duration={timelineDuration} seekTo={seekTo} />
        <span className="shrink-0 font-mono text-xs tabular-nums text-text-muted">/ {formatTime(timelineDuration)}</span>
        {mediaInfo && <Badge className="ml-1 hidden shrink-0 xl:inline-flex">{`${mediaInfo.width}×${mediaInfo.height} · ${mediaInfo.fps} fps`}</Badge>}
        {isLikelyUnsupported && <Badge tone="danger" className="min-w-0 truncate">{t(`像素格式可能不兼容：${pixelFormat}`, `Pixel format may be incompatible: ${pixelFormat}`)}</Badge>}
        {playbackProxyFailed && <Badge tone="danger" className="min-w-0 truncate">{t('代理生成失败', 'Proxy generation failed')}</Badge>}
      </div>

      <div className="flex items-center gap-1">
        <IconButton label={t('后退 5 秒', 'Back 5 seconds')} icon={<SkipBack aria-hidden size={15} fill="currentColor" />} onClick={() => step(-5)} tooltipSide="top" />
        <button
          type="button"
          aria-label={playing ? t('暂停', 'Pause') : t('播放', 'Play')}
          title={t('播放 / 暂停 (Space)', 'Play / Pause (Space)')}
          onClick={togglePlay}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-accent-gradient text-white shadow-accent outline-none transition-[transform,filter] duration-fast hover:brightness-110 focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-panel active:scale-95"
        >
          {playing
            ? <Pause aria-hidden size={16} fill="currentColor" />
            : <Play aria-hidden size={16} fill="currentColor" className="translate-x-px" />}
        </button>
        <IconButton label={t('前进 5 秒', 'Forward 5 seconds')} icon={<SkipForward aria-hidden size={15} fill="currentColor" />} onClick={() => step(5)} tooltipSide="top" />
      </div>

      <div className="flex min-w-0 items-center justify-end gap-0.5">
        <IconButton label={loop ? t('关闭循环播放', 'Turn off loop') : t('循环播放', 'Loop playback')} icon={<Repeat aria-hidden {...iconProps} />} active={loop} onClick={toggleLoop} tooltipSide="top" />
        <IconButton label={muted || volumePercent === 0 ? t('取消静音', 'Unmute') : t('静音', 'Mute')} icon={<VolumeIcon aria-hidden {...iconProps} />} onClick={toggleMuted} tooltipSide="top" />
        <input
          type="range"
          aria-label={t('预览音量', 'Preview volume')}
          title={t('预览音量（不影响导出）', 'Preview volume (does not affect exports)')}
          min={0}
          max={100}
          step={1}
          value={volumePercent}
          onChange={(event) => setPreviewVolume(Number(event.target.value) / 100)}
          className="mr-1 hidden w-16 lg:block"
          style={{ '--fill': `${volumePercent}%` } as React.CSSProperties}
        />
        <IconButton label={showGuides ? t('隐藏参考线', 'Hide guides') : t('显示参考线', 'Show guides')} icon={<Grid3x3 aria-hidden {...iconProps} />} active={showGuides} onClick={toggleGuides} tooltipSide="top" />
        <IconButton
          label={fullscreen ? t('退出全屏 (F)', 'Exit fullscreen (F)') : t('全屏预览 (F)', 'Fullscreen preview (F)')}
          icon={fullscreen ? <Minimize aria-hidden {...iconProps} /> : <Maximize aria-hidden {...iconProps} />}
          onClick={togglePreviewFullscreen}
          tooltipSide="top"
        />
      </div>
    </div>
  )

  const visibleText = findActiveSubtitles(subtitles, currentTime)
  const activeCues = visibleText.filter(cue => !cue.title)
  const activeTitles = visibleText.filter(cue => cue.title)
  // Container-height units scale against the displayed canvas, including fullscreen and panel resize.
  const subtitleStyle = fitDefaultCaption(captionStyle, canvasHeight)
  const scaled = (pixels: number) => (100 * pixels / canvasHeight) + 'cqh'
  const outline = subtitleStyle.outlineWidth
  const shadow = outline ? [[-1,0],[1,0],[0,-1],[0,1],[-0.7,-0.7],[0.7,-0.7],[-0.7,0.7],[0.7,0.7]]
    .map(([x,y]) => [scaled(x * outline), scaled(y * outline), subtitleStyle.outlineColor].join(' ')).join(', ') : undefined
  if (clips.length === 0 && !subtitles.length) return null

  if (!sourceFile && !visibleText.length && !hasVideoBuffers) {
    return (
      <div data-preview-shell className="ui-card flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="min-h-0 flex-1" style={previewStageStyle} />
        {playbackControls}
      </div>
    )
  }

  return (
    <div data-preview-shell className="ui-card flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Media container */}
      <div
        data-preview-stage
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3"
        style={previewStageStyle}
      >
        <div
          ref={canvasRef}
          className="relative overflow-hidden"
          style={canvasStyle}
          data-preview-timeline-time={currentTime.toFixed(4)}
          data-active-transition-id={activeTransitionPreview?.transition.id || ''}
        >
        {supportingVideoLayers
          .filter((clip) => !activeTransitionPreview || (
            clip.id !== activeTransitionPreview.left.id && clip.id !== activeTransitionPreview.right.id
          ))
          .map((clip) => (
            <PreviewVideoLayer
              key={clip.id}
              canvasWidth={canvasWidth}
              canvasHeight={canvasHeight}
              clip={clip}
              operationsByClip={operationsByClip}
              currentTime={currentTime}
              playing={playing}
              style={{
                ...buildVideoLayerStyle(getClipTransform(clip, operationsByClip), canvasWidth, canvasHeight),
                zIndex: videoLayerZ(clip)
              }}
            />
          ))}
        {hasVideoBuffers && videoBufferRefs.map((ref, rawIndex) => {
          const index = rawIndex as VideoBufferIndex
          const presentation = getVideoBufferPresentation(index)
          const clip = presentation.role === 'main' ? activeVideoClip :
            presentation.role === 'transition-left' ? activeTransitionPreview?.left :
            presentation.role === 'transition-right' ? activeTransitionPreview?.right : undefined
          const mask = clip && activePrivacy(operationsByClip[clip.id])
          const useSurface = Boolean(mask || clip?.mediaInfo.isImage)
          return (
            <FrameLayer key={index} clip={clip} crop={clip ? activeCrop(operationsByClip[clip.id]) : undefined}
              canvasWidth={canvasWidth} canvasHeight={canvasHeight} style={presentation.style}>{sourceStyle => <>
            <video
              ref={ref}
              data-preview-video={presentation.role}
              data-preview-buffer-index={index}
              data-preview-clip-id={videoBufferClipIds[index] || ''}
              className="pointer-events-none absolute inset-0"
              style={useSurface ? hiddenVideoStyle : sourceStyle}
              onLoadedMetadata={() => onLoadedMetadata(index)}
              onEnded={() => onEnded(index)}
              loop={false}
              muted
              preload="auto"
              onError={(event) => {
                const error = event.currentTarget.error
                console.error('Video playback error:', error)
                if (presentation.role === 'standby' || clip?.mediaInfo.isImage || (isLikelyUnsupported && !playbackProxyFailed)) return
                showToast(
                  playbackProxyFailed
                    ? translate('视频兼容代理生成失败，请检查素材文件', 'Compatible video proxy generation failed. Check the media file.')
                    : translate(
                        `视频预览加载失败${error?.code ? `（错误码 ${error.code}）` : ''}`,
                        `Video preview failed to load${error?.code ? ` (error code ${error.code})` : ''}`
                      ),
                  'error'
                )
              }}
              playsInline
              aria-hidden="true"
            />
            {clip && useSurface && <SourceSurface key={clip.id} clip={clip} video={ref}
              mask={mask || undefined} style={sourceStyle} />}
            </>}</FrameLayer>
          )
        })}
        {transitionMatteStyle && (
          <div
            className="pointer-events-none absolute inset-0"
            style={{ ...transitionMatteStyle, zIndex: transitionLayerZ + 2 }}
          />
        )}
        {hasActiveVideoClip && (
          <div
            role="group"
            tabIndex={0}
            data-preview-transform-handle
            aria-label={t('拖动调整当前视频片段位置；方向键微调', 'Drag to position the current video clip; use arrow keys for fine adjustments')}
            className={`absolute inset-0 touch-none outline-none focus-visible:ring-2 focus-visible:ring-accent ${activeTransitionPreview ? 'pointer-events-none' : 'cursor-move'}`}
            style={{
              transform: mainVideoStyle.transform,
              zIndex: 997,
              transformOrigin: 'center center'
            }}
            onPointerDown={beginTransformDrag}
            onPointerMove={moveTransformDrag}
            onPointerUp={(event) => {
              if (transformDragRef.current?.pointerId !== event.pointerId) return
              event.currentTarget.releasePointerCapture(event.pointerId)
              finishTransformDrag()
            }}
            onPointerCancel={finishTransformDrag}
            onLostPointerCapture={finishTransformDrag}
            onKeyDown={(event) => {
              if (!activeVideoClip || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
              event.preventDefault()
              activateClip(activeVideoClip.id)
              const amount = event.shiftKey ? 10 : 1
              setTransform({
                x: transform.x + (event.key === 'ArrowLeft' ? -amount : event.key === 'ArrowRight' ? amount : 0),
                y: transform.y + (event.key === 'ArrowUp' ? -amount : event.key === 'ArrowDown' ? amount : 0)
              })
            }}
          >
            <div
              className="absolute"
              style={sourceFrameStyle}
            >
              {activeVideoClip && activeVideoClip.id === selectedClipId && currentMask && !playing && !hasTransitionPreview &&
                <div className="absolute inset-0 overflow-hidden">
                  <div className="absolute inset-0" style={currentCrop ? sourceWindow(currentCrop, activeVideoClip.mediaInfo) : undefined}>
                    <PrivacyHandle mask={currentMask} clipId={activeVideoClip.id} transform={transform} />
                  </div>
                </div>}
            </div>
          </div>
        )}
        {visibleText.length > 0 && (
          <div className="pointer-events-none select-none absolute inset-0" style={{ containerType: 'size', zIndex: 998, fontFamily: subtitleStyle.fontFamily }}>
            <div className="absolute inset-0 flex flex-col items-center overflow-hidden text-center"
              style={{ justifyContent: { top: 'flex-start', center: 'center', bottom: 'flex-end' }[subtitleStyle.position],
                paddingBlock: subtitleStyle.position === 'center' ? 0 : scaled(subtitleStyle.marginV),
                color: subtitleStyle.fontColor, fontFamily: subtitleStyle.fontFamily, fontSize: scaled(subtitleStyle.fontSize),
                lineHeight: 1.15, textShadow: shadow }}>
              {activeCues.map(cue => <span key={cue.id} className="max-w-full whitespace-pre-wrap break-words"
                style={{ backgroundColor: subtitleStyle.backgroundColor + Math.round(subtitleStyle.backgroundOpacity * 2.55).toString(16).padStart(2, '0') }}>
                {cue.text}
              </span>)}
            </div>
            {activeTitles.map(cue => <TitleLayer key={cue.id} cue={cue} canvasHeight={canvasHeight} playing={playing} />)}
          </div>
        )}
        {showGuides && (
          <div aria-hidden className="pointer-events-none absolute inset-0" style={{ zIndex: 999 }}>
            <div className="absolute inset-y-0 left-1/3 w-px bg-white/35" />
            <div className="absolute inset-y-0 left-2/3 w-px bg-white/35" />
            <div className="absolute inset-x-0 top-1/3 h-px bg-white/35" />
            <div className="absolute inset-x-0 top-2/3 h-px bg-white/35" />
            <div className="absolute inset-[5%] border border-dashed border-white/45" />
          </div>
        )}
        </div>
      </div>

      {playbackControls}
    </div>
  )
}

export default VideoPreview
