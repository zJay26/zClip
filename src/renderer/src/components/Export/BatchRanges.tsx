import React from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { usePreferences } from '../../contexts/preferences'
import { useProjectStore } from '../../stores/project-store'
import { getClipTimelineRange } from '@shared/timeline-utils'
import { Button } from '../ui'

export type RangeRow = { start: string; end: string }
export const rangeValues = (rows: RangeRow[]) => rows.map(({ start, end }) => ({
  startTime: start.trim() ? Number(start) : NaN, endTime: end.trim() ? Number(end) : NaN
}))
const time = (value: number) => String(Math.floor(value * 10000) / 10000)

export function clipRows() {
  const { clips, operationsByClip, timelineDuration } = useProjectStore.getState()
  const video = clips.filter(c => c.track === 'video')
  const intervals = (video.length ? video : clips).map(c => getClipTimelineRange(c, operationsByClip))
    .sort((a,b) => a.start - b.start)
  const rows = Array.from(new Set(intervals.map(r => time(r.start) + ' ' + time(r.end)))).map(text => {
    const [start, end] = text.split(' ')
    return { start, end }
  })
  return rows.length && rows.length <= 100 ? rows : [{ start: '0', end: time(timelineDuration) }]
}

export function BatchRanges({ rows, onChange, valid }: {
  rows: RangeRow[]
  onChange: (rows: RangeRow[]) => void
  valid: boolean
}) {
  const { t } = usePreferences()
  return <section className="space-y-2 rounded-sm bg-panel-muted/60 p-3 text-xs">
    <div className="flex items-center justify-between gap-2">
      <span>{t('按时间段分别导出，保留范围内所有轨道。', 'Each range includes all timeline layers.')}</span>
      <Button size="sm" onClick={() => onChange(clipRows())}>{t('按片段填充', 'From clips')}</Button>
    </div>
    <div className="max-h-36 space-y-1.5 overflow-y-auto">
      {rows.map((r,i) => <div key={i} className="flex items-center gap-2">
        <span className="font-mono text-text-muted">{String(i+1).padStart(3,'0')}</span>
        {(['start', 'end'] as const).map(key => <label key={key} className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="shrink-0">{key === 'start' ? t('起点 (秒)', 'Start (s)') : t('终点 (秒)', 'End (s)')}</span>
          <input type="number" min="0" step="any" value={r[key]} className="ui-input min-w-0 w-full font-mono"
            onChange={e => onChange(rows.map((row,index) => index === i ? {...row, [key]: e.target.value} : row))} />
        </label>)}
        <Button size="sm" aria-label={t('移除范围', 'Remove range') + ' ' + (i+1)} disabled={rows.length === 1}
          onClick={() => onChange(rows.filter((_,index) => i !== index))}><Trash2 size={14}/></Button>
      </div>)}
    </div>
    <div className="flex items-center justify-between">
      <Button size="sm" leadingIcon={<Plus size={13}/>} disabled={rows.length >= 100}
        onClick={() => onChange([...rows,{start: rows.at(-1)?.end ?? '0', end:''}])}>{t('添加范围', 'Add range')}</Button>
      <span className={valid ? 'text-text-muted' : 'text-danger'}>{valid
        ? t('在所选目录新建文件夹，按序编号', 'Numbered outputs in a new subfolder')
        : t('请填写时间线内有效的范围', 'Choose valid ranges within the timeline')}</span>
    </div>
  </section>
}
