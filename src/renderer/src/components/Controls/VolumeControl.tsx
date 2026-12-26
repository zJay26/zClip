// ============================================================
// VolumeControl — 音量调节: 0% – 1000%
// ============================================================

import React from 'react'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import ParamSlider from '../common/ParamSlider'
import { ToggleGroup } from '../ui'
import { usePreferences } from '../../contexts/preferences'

const PRESETS = [0, 50, 100, 200, 300]

const VolumeControl: React.FC = () => {
  const { t } = usePreferences()
  const { audioOperations, setVolume } = useProjectStore(useShallow((state) => ({
    audioOperations: state.getAudioOperationsForSelection(),
    setVolume: state.setVolume
  })))
  const volumeOp = audioOperations.find((op) => op.type === 'volume')
  const percent = volumeOp ? (volumeOp.params as { percent: number }).percent : 100

  return (
    <div className="space-y-2">
      <ParamSlider
        label={t('音量', 'Volume')}
        value={percent}
        min={0}
        max={1000}
        step={1}
        unit="%"
        defaultValue={100}
        onChange={setVolume}
        formatValue={(v) => `${Math.round(v)}`}
        parseValue={(str) => parseFloat(str.replace('%', '').trim())}
      />
      <ToggleGroup
        label={t('音量预设', 'Volume presets')}
        value={PRESETS.find((preset) => Math.round(percent) === preset) ?? null}
        onChange={(preset) => setVolume(preset)}
        options={PRESETS.map((preset) => ({ value: preset, label: `${preset}%` }))}
      />
    </div>
  )
}

export default VolumeControl
