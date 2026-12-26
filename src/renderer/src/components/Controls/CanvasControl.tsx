import React, { useEffect, useState } from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import type { CanvasPreset, CanvasSettings } from '../../../../shared/types'
import { ToggleGroup } from '../ui'
import { usePreferences } from '../../contexts/preferences'
import { cx } from '../../lib/utils'

const PRESETS: Array<{ preset: Exclude<CanvasPreset, 'custom'>; label: string; labelEn?: string; width: number; height: number }> = [
  { preset: 'source', label: '原始', labelEn: 'Source', width: 1920, height: 1080 },
  { preset: 'landscape', label: '16:9', width: 1920, height: 1080 },
  { preset: 'portrait', label: '9:16', width: 1080, height: 1920 },
  { preset: 'square', label: '1:1', width: 1080, height: 1080 },
  { preset: 'social', label: '4:5', width: 1080, height: 1350 }
]
const FRAME_RATES = [24, 25, 30, 50, 60] as const
const HEX_COLOR = /^#[0-9a-f]{6}$/i

const CanvasControl: React.FC = () => {
  const { t } = usePreferences()
  const { projectSettings, setProjectSettings } = useProjectStore(useShallow((state) => ({
    projectSettings: state.projectSettings,
    setProjectSettings: state.setProjectSettings
  })))
  const canvas = projectSettings.canvas
  const [hexText, setHexText] = useState(canvas.backgroundColor)
  useEffect(() => setHexText(canvas.backgroundColor), [canvas.backgroundColor])

  const updateCanvas = (patch: Partial<CanvasSettings>): void => {
    setProjectSettings({ canvas: { ...canvas, ...patch } })
  }

  return (
    <div className="space-y-4">
      <div>
        <span className="ui-label mb-1.5 block">{t('画面比例', 'Aspect ratio')}</span>
        <div className="grid grid-cols-5 gap-1.5" role="group" aria-label={t('画面比例', 'Aspect ratio')}>
          {PRESETS.map((preset) => {
            const selected = canvas.preset === preset.preset
            // A tiny outline of the frame shape makes the ratios scannable.
            const scale = 18 / Math.max(preset.width, preset.height)
            return (
              <button
                key={preset.preset}
                type="button"
                aria-pressed={selected}
                onClick={() => updateCanvas({ preset: preset.preset, width: preset.width, height: preset.height })}
                className={cx(
                  'flex h-14 flex-col items-center justify-center gap-1.5 rounded-sm border text-[10px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent',
                  selected
                    ? 'border-accent/45 bg-accent/15 text-accent-soft'
                    : 'border-transparent bg-panel-muted text-text-muted hover:bg-panel-hover hover:text-text-primary'
                )}
              >
                <span
                  aria-hidden
                  className={cx('rounded-[2px] border-[1.5px] border-current', preset.preset === 'source' && 'border-dashed')}
                  style={{ width: Math.round(preset.width * scale), height: Math.round(preset.height * scale) }}
                />
                {preset.labelEn ? t(preset.label, preset.labelEn) : preset.label}
              </button>
            )
          })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="ui-label mb-1 block">{t('宽度', 'Width')}</span>
          <input
            type="number"
            className="ui-input w-full font-mono tabular-nums"
            min={16}
            max={16_384}
            value={canvas.width}
            onChange={(e) =>
              updateCanvas({
                preset: 'custom',
                width: Math.max(16, Number(e.target.value) || canvas.width)
              })
            }
          />
        </label>
        <label>
          <span className="ui-label mb-1 block">{t('高度', 'Height')}</span>
          <input
            type="number"
            className="ui-input w-full font-mono tabular-nums"
            min={16}
            max={16_384}
            value={canvas.height}
            onChange={(e) =>
              updateCanvas({
                preset: 'custom',
                height: Math.max(16, Number(e.target.value) || canvas.height)
              })
            }
          />
        </label>
      </div>

      <div>
        <span className="ui-label mb-1 block">{t('背景色', 'Background')}</span>
        <div className="flex items-center gap-2">
          <label
            className="relative h-8 w-8 shrink-0 cursor-pointer overflow-hidden rounded-sm border border-border focus-within:ring-2 focus-within:ring-accent"
            style={{ backgroundColor: canvas.backgroundColor }}
            title={t('选择背景色', 'Choose background colour')}
          >
            <input
              type="color"
              aria-label={t('背景色', 'Background')}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              value={canvas.backgroundColor}
              onChange={(e) => updateCanvas({ backgroundColor: e.target.value })}
            />
          </label>
          <input
            type="text"
            aria-label={t('背景色十六进制值', 'Background hex value')}
            className="ui-input min-w-0 flex-1 font-mono uppercase"
            value={hexText}
            maxLength={7}
            spellCheck={false}
            onChange={(e) => {
              const next = e.target.value.trim()
              setHexText(next)
              if (HEX_COLOR.test(next)) updateCanvas({ backgroundColor: next.toLowerCase() })
            }}
            onBlur={() => setHexText(canvas.backgroundColor)}
          />
        </div>
      </div>

      <div>
        <span className="ui-label mb-1.5 block">{t('项目帧率', 'Project frame rate')}</span>
        <ToggleGroup
          label={t('项目帧率', 'Project frame rate')}
          value={FRAME_RATES.find((rate) => rate === (projectSettings.frameRate ?? 30)) ?? null}
          onChange={(frameRate) => setProjectSettings({ frameRate })}
          options={FRAME_RATES.map((frameRate) => ({ value: frameRate, label: String(frameRate) }))}
        />
      </div>
    </div>
  )
}

export default CanvasControl
