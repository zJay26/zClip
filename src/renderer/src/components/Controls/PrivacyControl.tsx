import { ScanEye } from 'lucide-react'
import type { PrivacyParams } from '@shared/types'
import { useProjectStore } from '../../stores/project-store'
import { usePreferences } from '../../contexts/preferences'
import { Button, InspectorSection, ToggleGroup } from '../ui'
import ParamSlider from '../common/ParamSlider'

export default function PrivacyControl({ clipId }: { clipId: string }) {
  const { t } = usePreferences()
  const op = useProjectStore(s => s.operationsByClip[clipId]?.find(o => o.type === 'privacy'))
  const setOperation = useProjectStore(s => s.setClipOperationById)
  const enabled = Boolean(op?.enabled)
  const mask = op?.params as PrivacyParams | undefined
  const label = t('马赛克与模糊', 'Mosaic & blur')
  return <InspectorSection title={label} icon={<ScanEye aria-hidden size={14} />} storageKey="privacy"
    meta={enabled && <span className="text-accent-soft">{mask?.mode === 'blur' ? t('模糊', 'Blur') : t('马赛克', 'Mosaic')}</span>}>
    <div className="space-y-3">
      <ToggleGroup label={label} value={enabled && mask ? mask.mode : 'off'}
        options={[
          { value: 'off', label: t('关闭', 'Off') },
          { value: 'mosaic', label: t('马赛克', 'Mosaic') },
          { value: 'blur', label: t('模糊', 'Blur') }
        ]}
        onChange={mode => setOperation(clipId, 'privacy', mode === 'off' ? {} : { mode }, mode !== 'off')} />
      {mask && enabled && <>
        <div className="flex gap-1.5">
          <Button size="sm" onClick={() => setOperation(clipId, 'privacy', { x: 0, y: 0, width: 100, height: 100 })}>
            {t('全画面', 'Full frame')}
          </Button>
          <Button size="sm" onClick={() => setOperation(clipId, 'privacy', { x: 25, y: 25, width: 50, height: 50 })}>
            {t('居中区域', 'Center area')}
          </Button>
        </div>
        {([
          ['strength', t('遮挡强度', 'Strength'), 1, 100],
          ['x', t('区域左侧', 'Left'), 0, 100 - mask.width],
          ['y', t('区域顶部', 'Top'), 0, 100 - mask.height],
          ['width', t('区域宽度', 'Width'), 1, 100 - mask.x],
          ['height', t('区域高度', 'Height'), 1, 100 - mask.y]
        ] as const).map(([key, name, min, max]) => <ParamSlider key={key} label={name}
          value={mask[key]} min={min} max={Math.max(min + 1, max)} step={1} unit="%"
          disabled={max <= min} onChange={(value, options) =>
            setOperation(clipId, 'privacy', { [key]: Math.min(value, max) }, true, options)} />)}
        <p className="text-xs leading-relaxed text-text-muted">
          {t('区域相对原素材固定。可在暂停时拖动遮挡框。只遮挡部分时段时，先分割片段。', 'The region stays fixed to the source. Drag it while paused. Split the clip first to restrict its duration.')}
        </p>
      </>}
    </div>
  </InspectorSection>
}
