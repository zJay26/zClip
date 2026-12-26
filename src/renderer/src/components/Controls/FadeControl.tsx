import React from 'react'
import { TrendingDown, TrendingUp, X } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import { formatTime } from '../../lib/utils'
import { Button } from '../ui'
import { usePreferences } from '../../contexts/preferences'

const FadeControl: React.FC = () => {
  const { t } = usePreferences()
  const {
    clips,
    selectedClipId,
    linkedGroups,
    audioFades,
    addAudioFade,
    deleteAudioFade
  } = useProjectStore(useShallow((state) => ({
    clips: state.clips,
    selectedClipId: state.selectedClipId,
    linkedGroups: state.linkedGroups,
    audioFades: state.audioFades,
    addAudioFade: state.addAudioFade,
    deleteAudioFade: state.deleteAudioFade
  })))

  const selectedClip = selectedClipId ? clips.find((clip) => clip.id === selectedClipId) : null
  const targetAudioClip =
    selectedClip?.track === 'audio'
      ? selectedClip
      : selectedClip
        ? clips.find(
            (clip) =>
              clip.track === 'audio' &&
              clip.groupId === selectedClip.groupId &&
              linkedGroups[selectedClip.groupId] !== false
          ) || null
        : null
  const fades = targetAudioClip
    ? audioFades.filter((fade) => fade.clipId === targetAudioClip.id)
    : []

  return (
    <div>
      <span className="ui-label mb-1.5 block">{t('淡入淡出', 'Fades')}</span>
      {!targetAudioClip ? (
        <p className="text-xs text-text-muted">{t('请选择音频片段，或选择已链接音频的视频片段。', 'Select an audio clip or a video clip with linked audio.')}</p>
      ) : (
        <div className="grid grid-cols-2 gap-1.5">
          {(['in', 'out'] as const).map((kind) => {
            const fade = fades.find((item) => item.kind === kind)
            const Icon = kind === 'in' ? TrendingUp : TrendingDown
            const name = kind === 'in' ? t('淡入', 'Fade in') : t('淡出', 'Fade out')
            if (!fade) {
              return (
                <Button key={kind} size="sm" leadingIcon={<Icon aria-hidden size={13} strokeWidth={1.75} />} onClick={() => addAudioFade(kind)}>
                  {kind === 'in' ? t('添加淡入', 'Add fade in') : t('添加淡出', 'Add fade out')}
                </Button>
              )
            }
            return (
              <div key={kind} className="flex min-h-7 items-center gap-1.5 rounded-sm border border-accent/35 bg-accent/15 pl-2 pr-0.5 text-[11px] text-accent-soft">
                <Icon aria-hidden size={13} strokeWidth={1.75} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate font-medium">
                  {name} <span className="font-mono tabular-nums opacity-80">{formatTime(Math.max(0, fade.endOffset - fade.startOffset))}</span>
                </span>
                <button
                  type="button"
                  aria-label={t(`删除${name}`, `Delete ${name.toLowerCase()}`)}
                  title={t('删除', 'Delete')}
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-xs outline-none hover:bg-accent/25 focus-visible:ring-2 focus-visible:ring-accent"
                  onClick={() => deleteAudioFade(fade.id)}
                >
                  <X aria-hidden size={12} />
                </button>
              </div>
            )
          })}
        </div>
      )}
      {targetAudioClip && fades.length > 0 && (
        <p className="mt-1.5 text-[10px] leading-relaxed text-text-muted">{t('在时间线上拖动淡化块的边缘可调整时长。', 'Drag a fade block’s edge on the timeline to change its length.')}</p>
      )}
    </div>
  )
}

export default FadeControl
