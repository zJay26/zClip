// ============================================================
// TimelineRuler — 标尺刻度 + 拖拽跳转播放头
// ============================================================

import React, { useCallback, useEffect, useState } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { formatTime } from '../../lib/utils'
import { RULER_HEIGHT, TIMELINE_TAIL_PX, getTickInterval } from './timeline-constants'

interface TimelineRulerProps {
  totalWidth: number
  pixelsPerSecond: number
  timelineDuration: number
  timeToX: (time: number) => number
  xToTime: (x: number) => number
  seekTo: (time: number) => void
  scrollLeft: number
  containerRect: DOMRect | null
}

const TimelineRuler: React.FC<TimelineRulerProps> = ({
  totalWidth,
  pixelsPerSecond,
  timelineDuration,
  timeToX,
  xToTime,
  seekTo,
  scrollLeft,
  containerRect
}) => {
  const subtitles = useProjectStore((state) => state.subtitles)
  const [scrubbing, setScrubbing] = useState(false)

  const getTimeFromClientX = useCallback(
    (clientX: number) => {
      if (!containerRect) return 0
      const x = clientX - containerRect.left + scrollLeft
      return xToTime(x)
    },
    [containerRect, scrollLeft, xToTime]
  )

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()
      setScrubbing(true)
      const time = getTimeFromClientX(e.clientX)
      seekTo(time)
    },
    [getTimeFromClientX, seekTo]
  )

  useEffect(() => {
    if (!scrubbing) return

    const handleMove = (e: MouseEvent): void => {
      const time = getTimeFromClientX(e.clientX)
      seekTo(time)
    }
    const handleUp = (): void => setScrubbing(false)

    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
    return () => {
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
    }
  }, [scrubbing, getTimeFromClientX, seekTo])

  // Generate tick marks (use index steps to avoid float drift)
  const tickInterval = getTickInterval(timelineDuration, pixelsPerSecond)
  const safePixelsPerSecond = Math.max(Number.EPSILON, pixelsPerSecond)
  const tailSeconds = TIMELINE_TAIL_PX / safePixelsPerSecond
  const effectiveDuration = timelineDuration + tailSeconds
  const ticks: { time: number; major: boolean }[] = []
  const minor = tickInterval.minor
  const major = tickInterval.major
  const majorStepCount = Math.max(1, Math.round(major / minor))
  const totalSteps = Math.ceil((effectiveDuration + minor) / minor)
  const visibleStart = Math.max(0, scrollLeft / safePixelsPerSecond - major)
  const visibleEnd = Math.min(effectiveDuration, (scrollLeft + (containerRect?.width || 1200)) / safePixelsPerSecond + major)
  const firstStep = Math.max(0, Math.floor(visibleStart / minor))
  const lastStep = Math.min(totalSteps, Math.ceil(visibleEnd / minor))
  for (let i = firstStep; i <= lastStep; i++) {
    const time = i * minor
    const isMajor = i % majorStepCount === 0
    ticks.push({ time, major: isMajor })
  }

  return (
    <div
      className="relative select-none"
      style={{
        width: totalWidth,
        height: RULER_HEIGHT,
        cursor: scrubbing ? 'col-resize' : 'pointer'
      }}
      onMouseDown={handleMouseDown}
    >
      {/* Ruler background */}
      <div className="absolute inset-0 border-b border-border-subtle" />

      {subtitles.filter((cue) => cue.startTime < Math.min(visibleEnd, timelineDuration) && cue.endTime > visibleStart)
        .map((cue) => <span key={cue.id} title={cue.text}
          className="absolute bottom-0 z-10 h-1 rounded-sm bg-accent"
          style={{ left: timeToX(cue.startTime), width: Math.max(1, (Math.min(cue.endTime, timelineDuration) - cue.startTime) * pixelsPerSecond - 1) }} />)}

      {/* Tick marks */}
      {ticks.map((tick, i) => (
        <div
          key={i}
          className="absolute bottom-0"
          style={{ left: timeToX(tick.time) }}
        >
          <div
            className={`w-px ${
              tick.major
                ? 'h-2.5 bg-text-muted/45'
                : 'h-1 bg-text-muted/25'
            }`}
          />
          {tick.major && (
            <span
              className="pointer-events-none absolute bottom-[11px] left-1.5 whitespace-nowrap font-mono text-[10px] tabular-nums text-text-muted"
            >
              {formatTime(tick.time)}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

export default React.memo(TimelineRuler)
