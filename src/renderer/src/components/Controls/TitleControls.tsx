import { Type } from 'lucide-react'
import type { SubtitleCue, TitleStyle } from '@shared/types'
import { usePreferences } from '../../contexts/preferences'
import { useProjectStore } from '../../stores/project-store'
import { commitProjectDrafts } from '../../stores/project-drafts'
import type { HistoryEditOptions } from '../../stores/project-store-types'
import ParamSlider from '../common/ParamSlider'
import { Button, ToggleGroup } from '../ui'

const project = useProjectStore.getState

export function AddTitleButton() {
  const { t } = usePreferences()
  function addTitle() {
    if (!commitProjectDrafts()) return
    const { currentTime, timelineDuration, projectSettings, clips, addSubtitle, selectSubtitle, showToast } = project()
    const firstVideo = clips.filter(c => c.track === 'video').sort((a, b) => a.startTime - b.startTime)[0]
    const { canvas } = projectSettings
    const height = canvas.preset === 'source' ? firstVideo?.mediaInfo.height ?? canvas.height : canvas.height
    const cue = addSubtitle({
      text: t('新标题', 'New title'), startTime: currentTime,
      endTime: timelineDuration > currentTime + 0.1 ? Math.min(timelineDuration, currentTime + 3) : currentTime + 3,
      title: {
        x: 50, y: 50, bold: true, fontSize: Math.min(300, Math.max(12, Math.round(height * 0.075))),
        fontColor: '#FFFFFF', backgroundColor: '#000000', backgroundOpacity: 45
      }
    })
    if (cue) selectSubtitle(cue.id)
    else showToast(t('已达到字幕数量上限', 'Subtitle limit reached'), 'error')
  }
  return <Button size="sm" leadingIcon={<Type aria-hidden size={13} />} onClick={addTitle}>
    {t('添加标题', 'Add title')}
  </Button>
}

/** A title has its own positioning and style, independent from the caption track. */
export default function TitleControls({ cue }: { cue: SubtitleCue }) {
  const { t } = usePreferences()
  if (!cue.title) return null
  const style = cue.title
  const patch = (change: Partial<TitleStyle>, options?: HistoryEditOptions) =>
    project().updateSubtitle(cue.id, { title: { ...style, ...change } }, options)
  return <section className="space-y-3 border-t border-border-subtle pt-3">
    <h3 className="text-xs font-semibold">{t('标题样式', 'Title style')}</h3>
    <ToggleGroup label={t('字重', 'Weight')} value={style.bold ? 1 : 0}
      options={[{ value: 0, label: t('常规', 'Regular') }, { value: 1, label: t('粗体', 'Bold') }]}
      onChange={value => patch({ bold: Boolean(value) })} />
    <div className="flex flex-wrap justify-between gap-2 text-xs text-text-secondary">
      {(['fontColor', 'backgroundColor'] as const).map(key => <label key={key} className="flex items-center gap-1.5">
        {key === 'fontColor' ? t('文字颜色', 'Text') : t('底色', 'Background')}
        <input type="color" value={style[key]} onChange={e => patch({ [key]: e.target.value })} />
      </label>)}
    </div>
    {([
      ['fontSize', t('标题字号', 'Title size'), 12, 300, 'px'],
      ['backgroundOpacity', t('标题底色不透明度', 'Background opacity'), 0, 100, '%'],
      ['x', t('标题水平位置', 'Title X'), 0, 100, '%'],
      ['y', t('标题垂直位置', 'Title Y'), 0, 100, '%']
    ] as const).map(([key, label, min, max, unit]) => <ParamSlider key={key} label={label}
      value={style[key]} min={min} max={max} step={1} unit={unit}
      onChange={(value, options) => patch({ [key]: value }, options)} />)}
    <p className="text-xs leading-relaxed text-text-muted">
      {t('可在预览中拖动标题。标题始终嵌入画面，不写入字幕文件。', 'Drag a title in the preview. Titles stay in the video and are excluded from caption files.')}
    </p>
  </section>
}
