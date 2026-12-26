// ============================================================
// ParamSlider — 通用参数控制: 滑块 + 数值输入联动
// 所有参数控制面板的基础组件
// ============================================================

import React, { useState, useCallback, useId, useRef, useLayoutEffect } from 'react'
import { registerProjectDraft } from '../../stores/project-drafts'
import { clamp } from '../../lib/utils'
import { useProjectStore } from '../../stores/project-store'
import type { HistoryEditOptions } from '../../stores/project-store-types'
import { usePreferences } from '../../contexts/preferences'

interface ParamSliderProps {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit?: string
  showInput?: boolean
  disabled?: boolean
  /** Double-clicking the slider restores this value. */
  defaultValue?: number
  onChange: (value: number, options?: HistoryEditOptions) => void
  /** Format value for display in the number input */
  formatValue?: (value: number) => string
  /** Parse display string back to number */
  parseValue?: (str: string) => number
}

const ParamSlider: React.FC<ParamSliderProps> = ({
  label,
  value,
  min,
  max,
  step,
  unit = '',
  showInput = true,
  disabled = false,
  defaultValue,
  onChange,
  formatValue,
  parseValue
}) => {
  const { t } = usePreferences()
  const id = useId()
  const rangeId = `${id}-range`
  const valueId = `${id}-value`
  const [inputValue, setInputValue] = useState('')
  const [editing, setEditing] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const numberInput = useRef<HTMLInputElement>(null)
  const draggingRef = useRef(false)
  const beginHistoryTransaction = useProjectStore((state) => state.beginHistoryTransaction)
  const commitHistoryTransaction = useProjectStore((state) => state.commitHistoryTransaction)

  const displayValue = formatValue ? formatValue(value) : value.toFixed(step < 1 ? (step < 0.1 ? 2 : 1) : 0)

  const handleSliderChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const val = parseFloat(e.target.value)
      onChange(clamp(val, min, max), {
        recordHistory: !draggingRef.current
      })
    },
    [onChange, min, max]
  )

  const beginContinuousChange = useCallback(() => {
    if (disabled || draggingRef.current) return
    draggingRef.current = true
    beginHistoryTransaction()
  }, [beginHistoryTransaction, disabled])

  const endContinuousChange = useCallback(() => {
    if (!draggingRef.current) return
    draggingRef.current = false
    commitHistoryTransaction()
  }, [commitHistoryTransaction])

  const handleSliderPointerDown = useCallback(
    (e: React.PointerEvent<HTMLInputElement>) => {
      beginContinuousChange()
      e.currentTarget.setPointerCapture?.(e.pointerId)
    },
    [beginContinuousChange]
  )

  const handleSliderPointerUp = useCallback(
    (e: React.PointerEvent<HTMLInputElement>) => {
      endContinuousChange()
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    },
    [endContinuousChange]
  )

  const handleSliderKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
        beginContinuousChange()
      }
    },
    [beginContinuousChange]
  )

  const handleSliderKeyUp = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
        endContinuousChange()
      }
    },
    [endContinuousChange]
  )

  const handleInputFocus = useCallback(() => {
    if (!editing) setInputValue(displayValue)
    setEditing(true)
  }, [displayValue, editing])

  const commitInput = useCallback((focus = false) => {
    if (!editing || inputValue === displayValue) {
      setEditing(false)
      return true
    }
    const parsed = parseValue ? parseValue(inputValue) : Number(inputValue)
    if (!inputValue.trim() || !Number.isFinite(parsed)) {
      setInvalid(true)
      if (focus) numberInput.current?.focus()
      return false
    }
    if (parsed !== value) onChange(clamp(parsed, min, max))
    setEditing(false)
    setInvalid(false)
    return true
  }, [editing, value, displayValue, inputValue, onChange, min, max, parseValue])

  useLayoutEffect(() => {
    if (editing && !disabled) return registerProjectDraft(() => commitInput(true))
  }, [editing, disabled, commitInput])

  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        ;(e.target as HTMLInputElement).blur()
      } else if (e.key === 'Escape') {
        e.stopPropagation()
        setInvalid(false)
        setEditing(false)
        setInputValue(displayValue)
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const direction = e.key === 'ArrowUp' ? 1 : -1
        const next = clamp(value + direction * step * (e.shiftKey ? 10 : 1), min, max)
        onChange(next)
        setInputValue(formatValue ? formatValue(next) : String(next))
      }
    },
    [displayValue, formatValue, max, min, onChange, step, value]
  )

  // Calculate slider fill percentage for visual feedback
  const range = max - min
  const percent = range > 0 ? ((value - min) / range) * 100 : 100

  return (
    <div className={`flex flex-col gap-1 ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
      {(showInput || label) && (
        <div className="flex items-center justify-between">
          {label ? <label htmlFor={rangeId} className="ui-label">{label}</label> : <span />}
          {showInput && (
            <div className="flex items-center gap-1">
              <input
                ref={numberInput}
                aria-invalid={invalid || undefined}
                type="text"
                id={valueId}
                aria-label={t(`${label}数值`, `${label} value`)}
                className="ui-input h-7 min-h-7 w-16 py-0.5 text-right font-mono text-[11px] tabular-nums"
                value={editing ? inputValue : displayValue}
                onChange={(e) => { setInputValue(e.target.value); setEditing(true); setInvalid(false) }}
                onFocus={handleInputFocus}
                onBlur={() => commitInput()}
                onKeyDown={handleInputKeyDown}
                disabled={disabled}
              />
              {unit && <span className="w-4 text-[11px] text-text-muted">{unit}</span>}
            </div>
          )}
        </div>
      )}
      {invalid && <p role="alert" className="text-xs text-danger">{t('请输入有效数值，Esc 可还原', 'Enter a number or press Esc to revert')}</p>}
      <div className="relative flex">
        <input
          id={rangeId}
          type="range"
          aria-label={label || t('参数', 'Parameter')}
          aria-valuetext={`${displayValue}${unit}`}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={handleSliderChange}
          onPointerDown={handleSliderPointerDown}
          onPointerUp={handleSliderPointerUp}
          onPointerCancel={endContinuousChange}
          onBlur={endContinuousChange}
          onKeyDown={handleSliderKeyDown}
          onKeyUp={handleSliderKeyUp}
          onDoubleClick={() => {
            if (defaultValue !== undefined) onChange(clamp(defaultValue, min, max))
          }}
          title={defaultValue !== undefined ? t('双击恢复默认值', 'Double-click to reset') : undefined}
          disabled={disabled}
          className="w-full"
          style={{ '--fill': `${clamp(percent, 0, 100)}%` } as React.CSSProperties}
        />
      </div>
    </div>
  )
}

export default ParamSlider
