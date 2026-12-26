// ============================================================
// SpeedControl — 倍速调节: 0.1x – 16x
// ============================================================

import React from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import ParamSlider from '../common/ParamSlider'
import { ToggleGroup } from '../ui'
import { usePreferences } from '../../contexts/preferences'

const PRESETS = [0.25, 0.5, 1, 1.5, 2]

const SpeedControl: React.FC = () => {
  const { t } = usePreferences()
  const { operations, setSpeed } = useProjectStore(useShallow((state) => ({
    operations: state.operations,
    setSpeed: state.setSpeed
  })))
  const speedOp = operations.find((op) => op.type === 'speed')
  const rate = speedOp ? (speedOp.params as { rate: number }).rate : 1.0

  return (
    <div className="space-y-2">
      <ParamSlider
        label={t('倍速', 'Speed')}
        value={rate}
        min={0.1}
        max={16.0}
        step={0.05}
        unit="x"
        defaultValue={1}
        onChange={setSpeed}
        formatValue={(v) => v.toFixed(2)}
      />
      <ToggleGroup
        label={t('倍速预设', 'Speed presets')}
        value={PRESETS.find((preset) => Math.abs(rate - preset) < 0.01) ?? null}
        onChange={(preset) => setSpeed(preset)}
        options={PRESETS.map((preset) => ({ value: preset, label: `${preset}x` }))}
      />
    </div>
  )
}

export default SpeedControl
