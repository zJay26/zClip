// ============================================================
// TrimControl — 片段范围面板: 精确输入入点 / 出点
// ============================================================

import React, { useLayoutEffect, useRef, useState, useCallback } from 'react'
import { registerProjectDraft } from '../../stores/project-drafts'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import { formatTime, parseTime, clamp } from '../../lib/utils'
import type { TrimParams, SpeedParams } from '../../../../shared/types'
import { usePreferences } from '../../contexts/preferences'

const TrimControl: React.FC = () => {
  const { t } = usePreferences()
  const { operations, duration, setTrim, clips, selectedClipId } = useProjectStore(useShallow((state) => ({
    operations: state.operations,
    duration: state.duration,
    setTrim: state.setTrim,
    clips: state.clips,
    selectedClipId: state.selectedClipId
  })))
  const selectedClip = selectedClipId ? clips.find((clip) => clip.id === selectedClipId) : null

  const trimOp = operations.find((op) => op.type === 'trim')
  const params = trimOp?.params as TrimParams | undefined
  const trimBoundStart = Math.max(0, Math.min(selectedClip?.trimBoundStart ?? 0, duration))
  const trimBoundEnd = Math.max(trimBoundStart, Math.min(selectedClip?.trimBoundEnd ?? duration, duration))
  const boundedClipDuration = Math.max(0, trimBoundEnd - trimBoundStart)
  const startTime = params?.startTime ?? trimBoundStart
  const endTime = params?.endTime ?? trimBoundEnd
  const speedOp = operations.find((op) => op.type === 'speed' && op.enabled)
  const speedRate = speedOp ? (speedOp.params as SpeedParams).rate : 1
  const trimmedDuration = Math.max(0, endTime - startTime)
  const visibleDuration = trimmedDuration / Math.max(0.01, speedRate)
  const keptStart = boundedClipDuration > 0 ? ((startTime - trimBoundStart) / boundedClipDuration) * 100 : 0
  const keptWidth = boundedClipDuration > 0 ? (trimmedDuration / boundedClipDuration) * 100 : 100

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-2 gap-2">
        <TimeInput
          label={t('入点', 'In point')}
          value={startTime}
          min={trimBoundStart}
          max={endTime - 0.1}
          onChange={(v) => setTrim({ startTime: v })}
        />
        <TimeInput
          label={t('出点', 'Out point')}
          value={endTime}
          min={startTime + 0.1}
          max={trimBoundEnd}
          onChange={(v) => setTrim({ endTime: v })}
        />
      </div>

      {/* Which part of the source is kept. */}
      <div aria-hidden className="relative h-1.5 overflow-hidden rounded-full bg-panel-hover">
        <div
          className="absolute inset-y-0 rounded-full bg-accent-gradient"
          style={{ left: `${clamp(keptStart, 0, 100)}%`, width: `${clamp(keptWidth, 1, 100)}%` }}
        />
      </div>

      <dl className="flex items-center justify-between gap-3 text-[11px]">
        <div className="flex items-baseline gap-1.5">
          <dt className="text-text-muted">{t('片段时长', 'Clip duration')}</dt>
          <dd className="font-mono tabular-nums text-text-secondary">{formatTime(boundedClipDuration)}</dd>
        </div>
        <div className="flex items-baseline gap-1.5">
          <dt className="text-text-muted">{t('时间轴时长', 'Timeline duration')}</dt>
          <dd className="font-mono tabular-nums text-text-primary">{formatTime(visibleDuration)}</dd>
        </div>
      </dl>
    </div>
  )
}

interface TimeInputProps {
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
}

const TimeInput: React.FC<TimeInputProps> = ({ label, value, min, max, onChange }) => {
  const { t } = usePreferences()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [invalid, setInvalid] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  const handleFocus = useCallback(() => {
    if (!editing) setText(formatTime(value))
    setEditing(true)
  }, [value, editing])

  const commit = useCallback((focus = false) => {
    if (!editing || text === formatTime(value)) {
      setEditing(false)
      return true
    }
    const parsed = /^(?:\d+:)?\d+(?:\.\d+)?$/.test(text.trim()) ? parseTime(text.trim()) : null
    if (parsed === null || !Number.isFinite(parsed)) {
      setInvalid(true)
      if (focus) input.current?.focus()
      return false
    }
    setEditing(false)
    setInvalid(false)
    if (parsed !== value) onChange(clamp(parsed, min, max))
    return true
  }, [editing, value, text, min, max, onChange])
  useLayoutEffect(() => {
    if (editing) return registerProjectDraft(() => commit(true))
  }, [editing, commit])

  return (
    <label className="block">
      <span className="ui-label mb-1 block">{label}</span>
      <input
        type="text" ref={input} aria-invalid={invalid || undefined}
        className="ui-input w-full font-mono text-xs tabular-nums"
        value={editing ? text : formatTime(value)}
        onChange={(e) => { setText(e.target.value); setEditing(true); setInvalid(false) }}
        onFocus={handleFocus}
        onBlur={() => commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          if (e.key === 'Escape') {
            e.stopPropagation()
            setInvalid(false)
            setEditing(false)
          }
        }}
      />
      {invalid && <span role="alert" className="text-xs text-danger">{t('请输入秒数或分秒时间码', 'Enter seconds or mm:ss')}</span>}
    </label>
  )
}

export default TrimControl
