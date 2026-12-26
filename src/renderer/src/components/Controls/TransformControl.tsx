import React from 'react'
import { FlipHorizontal2, FlipVertical2, RotateCcw } from 'lucide-react'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import type { TransformParams } from '../../../../shared/types'
import ParamSlider from '../common/ParamSlider'
import { Button, ToggleGroup } from '../ui'
import { usePreferences } from '../../contexts/preferences'

const DEFAULT_TRANSFORM: TransformParams = {
  fit: 'contain',
  scale: 1,
  x: 0,
  y: 0,
  rotation: 0,
  opacity: 100,
  flipX: false,
  flipY: false
}

const TransformControl: React.FC = () => {
  const { t } = usePreferences()
  const { operations, clips, selectedClipId, setTransform } = useProjectStore(useShallow((state) => ({
    operations: state.operations,
    clips: state.clips,
    selectedClipId: state.selectedClipId,
    setTransform: state.setTransform
  })))
  const selectedClip = selectedClipId ? clips.find((clip) => clip.id === selectedClipId) : null
  if (!selectedClip || selectedClip.track !== 'video') {
    return <p className="text-xs text-text-muted">{t('请选择视频片段调整构图。', 'Select a video clip to adjust its framing.')}</p>
  }

  const transformOp = operations.find((op) => op.type === 'transform')
  const params: TransformParams = {
    ...DEFAULT_TRANSFORM,
    ...(transformOp?.params as Partial<TransformParams> | undefined)
  }
  const changed = (Object.keys(DEFAULT_TRANSFORM) as Array<keyof TransformParams>)
    .some((key) => params[key] !== DEFAULT_TRANSFORM[key])

  return (
    <div className="space-y-3.5">
      <ToggleGroup<TransformParams['fit']>
        label={t('画面适配方式', 'Frame fit')}
        value={params.fit}
        onChange={(fit) => setTransform({ fit })}
        options={[
          { value: 'contain', label: t('适应', 'Fit') },
          { value: 'cover', label: t('裁满', 'Fill') },
          { value: 'stretch', label: t('拉伸', 'Stretch') }
        ]}
      />

      <ParamSlider
        label={t('缩放', 'Scale')}
        value={params.scale}
        min={0.1}
        max={4}
        step={0.01}
        unit="x"
        defaultValue={DEFAULT_TRANSFORM.scale}
        onChange={(scale, options) => setTransform({ scale }, options)}
        formatValue={(v) => v.toFixed(2)}
      />
      <ParamSlider
        label={t('水平', 'Horizontal')}
        value={params.x}
        min={-2000}
        max={2000}
        step={1}
        unit="px"
        defaultValue={DEFAULT_TRANSFORM.x}
        onChange={(x, options) => setTransform({ x }, options)}
        formatValue={(v) => `${Math.round(v)}`}
      />
      <ParamSlider
        label={t('垂直', 'Vertical')}
        value={params.y}
        min={-2000}
        max={2000}
        step={1}
        unit="px"
        defaultValue={DEFAULT_TRANSFORM.y}
        onChange={(y, options) => setTransform({ y }, options)}
        formatValue={(v) => `${Math.round(v)}`}
      />
      <ParamSlider
        label={t('不透明度', 'Opacity')}
        value={params.opacity}
        min={0}
        max={100}
        step={1}
        unit="%"
        defaultValue={DEFAULT_TRANSFORM.opacity}
        onChange={(opacity, options) => setTransform({ opacity }, options)}
        formatValue={(v) => `${Math.round(v)}`}
      />

      <div>
        <span className="ui-label mb-1.5 block">{t('旋转与翻转', 'Rotate & flip')}</span>
        <div className="flex gap-1.5">
          <ToggleGroup<TransformParams['rotation']>
            label={t('旋转', 'Rotation')}
            className="flex-1"
            value={params.rotation}
            onChange={(rotation) => setTransform({ rotation })}
            options={([0, 90, 180, 270] as const).map((rotation) => ({ value: rotation, label: `${rotation}°` }))}
          />
          <Button
            size="sm"
            active={params.flipX}
            className="w-8 px-0"
            aria-label={t('水平翻转', 'Flip horizontal')}
            title={t('水平翻转', 'Flip horizontal')}
            onClick={() => setTransform({ flipX: !params.flipX })}
          >
            <FlipHorizontal2 aria-hidden size={14} strokeWidth={1.75} />
          </Button>
          <Button
            size="sm"
            active={params.flipY}
            className="w-8 px-0"
            aria-label={t('垂直翻转', 'Flip vertical')}
            title={t('垂直翻转', 'Flip vertical')}
            onClick={() => setTransform({ flipY: !params.flipY })}
          >
            <FlipVertical2 aria-hidden size={14} strokeWidth={1.75} />
          </Button>
        </div>
      </div>

      {changed && (
        <Button
          size="sm"
          variant="ghost"
          className="w-full"
          leadingIcon={<RotateCcw aria-hidden size={13} strokeWidth={1.75} />}
          onClick={() => setTransform({ ...DEFAULT_TRANSFORM })}
        >
          {t('重置构图', 'Reset framing')}
        </Button>
      )}
    </div>
  )
}

export default TransformControl
