import React, { useEffect, useState } from 'react'
import { AudioLines, Film, Move, SlidersHorizontal, Timer, Volume2 } from 'lucide-react'
import SubtitleControl from '../Controls/SubtitleControl'
import PrivacyControl from '../Controls/PrivacyControl'
import TrimControl from '../Controls/TrimControl'
import SpeedControl from '../Controls/SpeedControl'
import VolumeControl from '../Controls/VolumeControl'
import PitchControl from '../Controls/PitchControl'
import CanvasControl from '../Controls/CanvasControl'
import TransformControl from '../Controls/TransformControl'
import CropControl from '../Controls/CropControl'
import FadeControl from '../Controls/FadeControl'
import TransitionControl from '../Controls/TransitionControl'
import { InspectorSection, SegmentedControl } from '../ui'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import { formatTime } from '../../lib/utils'
import { getClipTimelineRange } from '@shared/timeline-utils'
import ParamSlider from '../common/ParamSlider'
import { usePreferences } from '../../contexts/preferences'

type InspectorTab = 'clip' | 'canvas' | 'transitions' | 'subtitles'
const INSPECTOR_TAB_KEY = 'zclip.ui.inspector-tab.v1'
const sectionIcon = { size: 14, strokeWidth: 1.75 } as const

function readInitialTab(): InspectorTab {
  try {
    const value = window.localStorage.getItem(INSPECTOR_TAB_KEY)
    return value === 'canvas' || value === 'transitions' || value === 'subtitles' ? value : 'clip'
  } catch {
    return 'clip'
  }
}

const PanelIntro: React.FC<{ title: string; text: string }> = ({ title, text }) => (
  <div className="mb-4">
    <h2 className="text-sm font-semibold tracking-[-0.01em] text-text-primary">{title}</h2>
    <p className="mt-1 text-xs leading-relaxed text-text-muted">{text}</p>
  </div>
)

function ImageTiming({ clipId }: { clipId: string }) {
  const { t } = usePreferences()
  const clip = useProjectStore(s => s.clips.find(c => c.id === clipId))
  const ops = useProjectStore(s => s.operationsByClip[clipId])
  if (!clip) return null
  const range = getClipTimelineRange(clip, { [clipId]: ops })
  const sourceLength = range.trimEnd - range.trimStart
  return <ParamSlider label={t('图片时长', 'Image duration')} unit="s" value={range.visibleDuration}
    min={sourceLength / 16} max={sourceLength * 10} step={0.01} defaultValue={sourceLength}
    onChange={(duration, options) => useProjectStore.getState().setClipOperationById(clipId, 'speed',
      { rate: sourceLength / duration }, undefined, options)} />
}

const InspectorPanel: React.FC<{ seekTo?: (time: number) => void; onOpenAiSettings?: () => void }> = ({ seekTo, onOpenAiSettings }) => {
  const selectedSubtitleId = useProjectStore(state => state.selectedSubtitleId)
  const { t } = usePreferences()
  const { selectedClipId, selectedClipIds, selectedTransitionId, clips } = useProjectStore(useShallow((state) => ({
    selectedClipId: state.selectedClipId,
    selectedClipIds: state.selectedClipIds,
    selectedTransitionId: state.selectedTransitionId,
    clips: state.clips
  })))
  const [tab, setTab] = useState<InspectorTab>(readInitialTab)
  useEffect(() => {
    if (!selectedTransitionId) return
    setTab('transitions')
    try { window.localStorage.setItem(INSPECTOR_TAB_KEY, 'transitions') } catch { /* best effort */ }
  }, [selectedTransitionId])
  useEffect(() => {
    if (!selectedSubtitleId) return
    setTab('subtitles')
    try { window.localStorage.setItem(INSPECTOR_TAB_KEY, 'subtitles') } catch { /* best effort */ }
  }, [selectedSubtitleId])
  const selectedClip = selectedClipId ? clips.find((clip) => clip.id === selectedClipId) ?? null : null
  const hasAudio = Boolean(selectedClip?.mediaInfo.hasAudio)
  const fileName = selectedClip?.filePath.split(/[\\/]/).pop()
  const isVideoClip = selectedClip?.track === 'video'

  const selectTab = (next: InspectorTab): void => {
    setTab(next)
    try { window.localStorage.setItem(INSPECTOR_TAB_KEY, next) } catch { /* best effort */ }
  }

  return (
    <aside className="ui-card flex h-full w-full flex-col overflow-hidden">
      <div className="p-2">
        <SegmentedControl
          idPrefix="inspector"
          label={t('检查器内容', 'Inspector content')}
          value={tab}
          onChange={selectTab}
          options={[
            { value: 'clip', label: t('片段', 'Clip') },
            { value: 'canvas', label: t('画布', 'Canvas') },
            { value: 'transitions', label: t('转场', 'Transitions') },
            { value: 'subtitles', label: t('字幕', 'Subtitles') }
          ]}
        />
      </div>

      <div
        id={`inspector-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`inspector-tab-${tab}`}
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto border-t border-border-subtle outline-none"
      >
        {tab === 'clip' && !selectedClip && (
          <div className="flex h-full min-h-52 flex-col items-center justify-center px-6 text-center">
            <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-md bg-panel-muted text-text-muted">
              <SlidersHorizontal aria-hidden size={19} strokeWidth={1.5} />
            </div>
            <p className="text-sm font-medium text-text-secondary">{t('选择一个片段', 'Select a clip')}</p>
            <p className="mt-1 text-xs leading-relaxed text-text-muted">{t('片段的画面、时间与声音参数会显示在这里。', 'Video, timing, and audio controls for the clip appear here.')}</p>
          </div>
        )}

        {tab === 'clip' && selectedClip && (
          <>
            <div className="flex items-center gap-3 border-b border-border-subtle px-4 py-3">
              <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-sm ${isVideoClip ? 'bg-timeline-video/15 text-timeline-video' : 'bg-timeline-audio/15 text-timeline-audio'}`}>
                {isVideoClip ? <Film aria-hidden size={17} strokeWidth={1.75} /> : <AudioLines aria-hidden size={17} strokeWidth={1.75} />}
              </span>
              <div className="min-w-0">
                <p className="truncate text-[13px] font-semibold tracking-[-0.01em] text-text-primary" title={fileName}>{fileName}</p>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-text-muted">
                  <span>{selectedClip.mediaInfo.isImage ? t('图片', 'Image') : isVideoClip ? t('视频片段', 'Video clip') : t('音频片段', 'Audio clip')}</span>
                  <span aria-hidden>·</span>
                  <span className="font-mono tabular-nums">{formatTime(selectedClip.duration)}</span>
                  {isVideoClip && selectedClip.mediaInfo.width > 0 && selectedClipIds.length <= 1 && (
                    <><span aria-hidden>·</span><span className="font-mono tabular-nums">{selectedClip.mediaInfo.width}×{selectedClip.mediaInfo.height}</span></>
                  )}
                  {selectedClipIds.length > 1 && <><span aria-hidden>·</span><span className="text-accent-soft">{t(`已选 ${selectedClipIds.length} 项`, `${selectedClipIds.length} selected`)}</span></>}
                </div>
              </div>
            </div>
            {isVideoClip && (
              <InspectorSection title={t('画面', 'Video')} icon={<Move aria-hidden {...sectionIcon} />} storageKey="video">
                <div className="space-y-3">
                  <CropControl key={selectedClip.id} clip={selectedClip} seekTo={seekTo} />
                  <TransformControl />
                </div>
              </InspectorSection>
            )}
            <InspectorSection title={t('时间', 'Timing')} icon={<Timer aria-hidden {...sectionIcon} />} storageKey="timing">
              <div className="space-y-4">
                {selectedClip.mediaInfo.isImage ? <ImageTiming clipId={selectedClip.id} /> : <><TrimControl /><SpeedControl /></>}
              </div>
            </InspectorSection>
            {isVideoClip && <PrivacyControl clipId={selectedClip.id} />}
            {hasAudio && (
              <InspectorSection title={t('声音', 'Audio')} icon={<Volume2 aria-hidden {...sectionIcon} />} storageKey="audio">
                <div className="space-y-4">
                  <VolumeControl />
                  <PitchControl />
                  <FadeControl />
                </div>
              </InspectorSection>
            )}
          </>
        )}

        {tab === 'subtitles' && <SubtitleControl seekTo={seekTo} onOpenAiSettings={onOpenAiSettings} />}
        {tab === 'canvas' && (
          <div className="p-4">
            <PanelIntro title={t('项目画布', 'Project canvas')} text={t('设置最终画面的比例、分辨率与背景。', 'Set the final aspect ratio, resolution, and background.')} />
            <CanvasControl />
          </div>
        )}

        {tab === 'transitions' && (
          <div className="p-4">
            <PanelIntro title={t('转场', 'Transitions')} text={t('点击快速应用，或拖到时间线中高亮的剪辑点。', 'Click to apply quickly, or drag onto a highlighted timeline cut.')} />
            <TransitionControl />
          </div>
        )}
      </div>
    </aside>
  )
}

export default InspectorPanel
