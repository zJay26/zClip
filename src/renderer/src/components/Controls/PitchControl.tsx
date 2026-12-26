// ============================================================
// PitchControl — 音调调节: 25% – 400%
// ============================================================

import React from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import ParamSlider from '../common/ParamSlider'
import { ToggleGroup } from '../ui'
import { usePreferences } from '../../contexts/preferences'

const PRESETS = [50, 75, 100, 125, 150]

const PitchControl: React.FC = () => {
  const { t } = usePreferences()
  const { audioOperations, setPitch } = useProjectStore(useShallow((state) => ({
    audioOperations: state.getAudioOperationsForSelection(),
    setPitch: state.setPitch
  })))
  const pitchOp = audioOperations.find((op) => op.type === 'pitch')
  const percent = pitchOp ? (pitchOp.params as { percent: number }).percent : 100

  return (
    <div className="space-y-2">
      <ParamSlider
        label={t('音调', 'Pitch')}
        value={percent}
        min={25}
        max={400}
        step={1}
        unit="%"
        defaultValue={100}
        onChange={setPitch}
        formatValue={(v) => `${Math.round(v)}`}
        parseValue={(str) => parseFloat(str.replace('%', '').trim())}
      />
      <ToggleGroup
        label={t('音调预设', 'Pitch presets')}
        value={PRESETS.find((preset) => percent === preset) ?? null}
        onChange={(preset) => setPitch(preset)}
        options={PRESETS.map((preset) => ({ value: preset, label: `${preset}%` }))}
      />
    </div>
  )
}

export default PitchControl
