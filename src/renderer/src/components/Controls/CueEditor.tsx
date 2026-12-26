import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { SubtitleCue } from '@shared/types'
import { retimeSubtitle } from '@shared/subtitle-utils'
import { getClipTimelineRange } from '@shared/timeline-utils'
import { useProjectStore } from '../../stores/project-store'
import { registerProjectDraft } from '../../stores/project-drafts'
import { usePreferences } from '../../contexts/preferences'
import { Button } from '../ui'

const project = useProjectStore.getState
const fieldClass = 'w-full rounded-sm border border-border-subtle bg-panel-muted px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent'
type Field = 'text' | 'startTime' | 'endTime'
type Draft = Partial<Record<Field, string>>

export default function CueEditor({ cue }: { cue: SubtitleCue }) {
  const { t } = usePreferences()
  const [draft, setDraft] = useState<Draft>({})
  const [error, setError] = useState('')
  const text = useRef<HTMLTextAreaElement>(null)
  const start = useRef<HTMLInputElement>(null)
  const end = useRef<HTMLInputElement>(null)
  const documentId = useProjectStore(s => s.documentId)
  const clips = useProjectStore(s => s.clips)
  const operations = useProjectStore(s => s.operationsByClip)
  const available = useMemo(() => clips.filter(c => {
    const range = getClipTimelineRange(c, operations)
    return cue.startTime >= range.start - 1e-7 && cue.endTime <= range.end + 1e-7
  }), [clips, operations, cue.startTime, cue.endTime])

  function change(field: Field, value: string) {
    setDraft(prev => ({ ...prev, [field]: value }))
    setError('')
  }
  function reset() {
    setDraft({})
    setError('')
  }
  function commit(focus = false) {
    if (!Object.keys(draft).length || project().documentId !== documentId) return true
    const current = project().subtitles.find(c => c.id === cue.id)
    if (!current) return false
    const value = draft.text ?? current.text
    const startTime = draft.startTime === undefined ? current.startTime : Number.parseFloat(draft.startTime)
    const endTime = draft.endTime === undefined ? current.endTime : Number.parseFloat(draft.endTime)
    const timing = retimeSubtitle(current, startTime, endTime)
    const ok = project().updateSubtitle(cue.id, { ...timing, text: value, ...(value !== current.text && { words: undefined }) })
    if (ok) {
      reset()
      return true
    }
    setError(!value.trim()
      ? t('文本不能为空', 'Text cannot be empty')
      : t('请检查时间范围。跟随字幕必须位于所属片段内。', 'Check the time range. Linked cues must fit within their clips.'))
    if (focus) {
      if (!value.trim()) text.current?.focus()
      else if (draft.startTime !== undefined) start.current?.focus()
      else end.current?.focus()
    }
    return false
  }

  useLayoutEffect(() => {
    if (Object.keys(draft).length) return registerProjectDraft(() => commit(true))
  })
  return <div className="space-y-2 border-t border-border-subtle pt-3"
    onKeyDown={event => {
      if (event.key === 'Escape' && Object.keys(draft).length) {
        event.stopPropagation()
        reset()
      }
    }}>
    <label className="block space-y-1 text-xs text-text-secondary">
      <span>{cue.title ? t('标题文本', 'Title text') : t('字幕文本', 'Cue text')}</span>
      <textarea ref={text} rows={2} maxLength={2000} className={fieldClass} value={draft.text ?? cue.text}
        onChange={e => change('text', e.target.value)} onBlur={() => commit()} />
    </label>
    <div className="flex items-end gap-2">
      {(['startTime', 'endTime'] as const).map(field => <label key={field} className="min-w-0 flex-1 space-y-1 text-[11px] text-text-muted">
        <span>{field === 'startTime' ? t('开始（秒）', 'Start (s)') : t('结束（秒）', 'End (s)')}</span>
        <input ref={field === 'startTime' ? start : end} className={fieldClass + ' font-mono'} type="number" step="0.001" min="0"
          value={draft[field] ?? Number(cue[field].toFixed(3))}
          onChange={e => change(field, e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
          onBlur={() => commit()} />
      </label>)}
      <Button size="sm" variant="ghost" aria-label={t('删除字幕', 'Delete cue')} title={t('删除字幕', 'Delete cue')}
        onClick={() => project().deleteSubtitles([cue.id])}><Trash2 aria-hidden size={13} strokeWidth={1.75} /></Button>
    </div>
    {!cue.title && <label className="block space-y-1 text-xs text-text-secondary">
      <span>{t('时间绑定', 'Timing')}</span>
      <select className={fieldClass} value={cue.clipId ?? ''}
        onChange={e => project().updateSubtitle(cue.id, { clipId: e.target.value || undefined })}>
        <option value="">{t('固定在时间线上', 'Fixed on timeline')}</option>
        {available.map(c => <option key={c.id} value={c.id}>
          {t('跟随', 'Follow')} {c.track === 'audio' ? 'A' : 'V'}{c.trackIndex + 1} · {c.filePath.split(/[\\/]/).pop()}
        </option>)}
      </select>
    </label>}
    {error && <p role="alert" className="text-xs text-danger">{error} <button type="button" onClick={reset} className="underline">{t('还原', 'Revert')}</button></p>}
  </div>
}
