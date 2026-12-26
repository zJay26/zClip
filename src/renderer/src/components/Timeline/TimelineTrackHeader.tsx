// ============================================================
// TimelineTrackHeader — 左侧轨道标签 (V1/V2/A1/A2)
// ============================================================

import React from 'react'
import { AudioLines, Film, Minus, Plus } from 'lucide-react'
import { HEADER_WIDTH, RULER_HEIGHT, SUBTITLE_TRACK_HEIGHT } from './timeline-constants'
import { usePreferences } from '../../contexts/preferences'

interface TimelineTrackHeaderProps {
  hasSubtitles?: boolean
  hasTitles?: boolean
  videoTrackCount: number
  audioTrackCount: number
  addVideoTrack: () => void
  removeVideoTrack: () => void
  addAudioTrack: () => void
  removeAudioTrack: () => void
  trackHeight: number
  trackGap: number
  groupGap: number
}

interface TrackActionButtonProps {
  onClick: () => void
  title: string
  type: 'add' | 'remove'
  size: number
}

const TrackActionButton: React.FC<TrackActionButtonProps> = ({ onClick, title, type, size }) => {
  const Icon = type === 'add' ? Plus : Minus
  return (
    <button
      type="button"
      className="flex shrink-0 items-center justify-center rounded-xs text-text-muted outline-none transition-colors hover:bg-panel-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-accent"
      style={{ width: size, height: size }}
      onClick={onClick}
      title={title}
      aria-label={title}
    >
      <Icon aria-hidden size={Math.max(6, Math.min(13, size - 5))} strokeWidth={2} />
    </button>
  )
}

const TimelineTrackHeader: React.FC<TimelineTrackHeaderProps> = ({
  videoTrackCount,
  audioTrackCount,
  hasSubtitles,
  hasTitles,
  addVideoTrack,
  removeVideoTrack,
  addAudioTrack,
  removeAudioTrack,
  trackHeight,
  trackGap,
  groupGap
}) => {
  const { t } = usePreferences()
  const videoAreaHeight = videoTrackCount * trackHeight + Math.max(0, videoTrackCount - 1) * trackGap
  const audioAreaHeight = audioTrackCount * trackHeight + Math.max(0, audioTrackCount - 1) * trackGap
  const actionSize = Math.max(6, Math.min(20, trackHeight - 2))
  const labelFontSize = Math.max(6, Math.min(11, trackHeight * 0.55))
  const showIcon = trackHeight >= 22

  const renderTrack = (
    kind: 'video' | 'audio',
    index: number,
    count: number,
    add: () => void,
    remove: () => void
  ): React.ReactElement => {
    const Icon = kind === 'video' ? Film : AudioLines
    return (
      <div
        key={`${kind}-${index}`}
        className="flex items-center justify-between overflow-hidden pl-2.5 pr-1"
        style={{ height: trackHeight, marginTop: index > 0 ? trackGap : 0 }}
      >
        <span
          className={`flex items-center gap-1.5 font-mono font-semibold leading-none ${kind === 'video' ? 'text-timeline-video' : 'text-timeline-audio'}`}
          style={{ fontSize: labelFontSize }}
        >
          {showIcon && <Icon aria-hidden size={12} strokeWidth={2} className="opacity-80" />}
          {kind === 'video' ? 'V' : 'A'}{index + 1}
        </span>
        {index === count - 1 && (
          <div className="flex items-center">
            <TrackActionButton
              onClick={remove}
              title={kind === 'video' ? t('减少画面轨道', 'Remove video track') : t('减少音频轨道', 'Remove audio track')}
              type="remove"
              size={actionSize}
            />
            <TrackActionButton
              onClick={add}
              title={kind === 'video' ? t('增加画面轨道', 'Add video track') : t('增加音频轨道', 'Add audio track')}
              type="add"
              size={actionSize}
            />
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      className="h-full shrink-0 select-none overflow-hidden border-r border-border-subtle"
      style={{ width: HEADER_WIDTH }}
    >
      <div className="border-b border-border-subtle" style={{ height: RULER_HEIGHT }} />

      <div style={{ height: videoAreaHeight }}>
        {Array.from({ length: videoTrackCount }).map((_, i) => renderTrack('video', i, videoTrackCount, addVideoTrack, removeVideoTrack))}
      </div>

      <div style={{ height: groupGap }} />

      <div style={{ height: audioAreaHeight }}>
        {Array.from({ length: audioTrackCount }).map((_, i) => renderTrack('audio', i, audioTrackCount, addAudioTrack, removeAudioTrack))}
      </div>
      {hasSubtitles && <div className="flex items-center border-t border-border-subtle pl-2.5 font-mono text-[11px] font-semibold text-accent-soft" style={{ height: SUBTITLE_TRACK_HEIGHT }} title={t('字幕', 'Subtitles')}>S1</div>}
      {hasTitles && <div className="flex items-center border-t border-border-subtle pl-2.5 font-mono text-[11px] font-semibold text-accent-soft" style={{ height: SUBTITLE_TRACK_HEIGHT }} title={t('标题', 'Titles')}>T1</div>}
    </div>
  )
}

export default React.memo(TimelineTrackHeader)
