import React, { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Crop, RotateCcw } from 'lucide-react'
import type { CropParams, TimelineClip } from '@shared/types'
import { activeCrop, cropCanvas, dragCrop, editCrop, fullFrame, presetCrop, type CropHandle } from '@shared/crop'
import { activePrivacy } from '@shared/privacy'
import { getClipTimelineRange, timelineTimeToMediaTime } from '@shared/timeline-utils'
import { usePreferences } from '../../contexts/preferences'
import { toMediaUrl } from '../../lib/utils'
import { commitProjectDrafts } from '../../stores/project-drafts'
import { useProjectStore } from '../../stores/project-store'
import SourceSurface from '../Preview/SourceSurface'
import { Button, Dialog, ToggleGroup } from '../ui'

const store = useProjectStore.getState
const handles: CropHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const presets = { '16:9': 16/9, '9:16': 9/16, '4:3': 4/3, '3:4': 3/4, '1:1': 1 }
type Preset = 'free' | 'original' | keyof typeof presets

function PixelField({ label, value, max, min, onCommit }: {
  label: string; value: number; max: number; min: number; onCommit: (value: number) => void
}) {
  const [text, setText] = useState<string>()
  return <label className="flex min-w-0 flex-col gap-1 text-xs text-text-secondary">{label}
    <input className="ui-input w-full font-mono tabular-nums" type="number" step={1} min={min} max={max}
      value={text ?? value} onChange={event => setText(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}
      onBlur={event => {
        const next = event.currentTarget.valueAsNumber
        if (Number.isFinite(next) && next !== value) onCommit(next)
        setText(undefined)
      }} />
  </label>
}

function CropEditor({ clip, initial, onClose }: {
  clip: TimelineClip; initial?: CropParams; onClose: () => void
}) {
  const { t } = usePreferences()
  const source = clip.mediaInfo
  const [rect, setRect] = useState(() => initial ?? fullFrame(source))
  const [preset, setPreset] = useState<Preset>('free')
  const [resize, setResize] = useState(false)
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState(false)
  const [revision] = useState(() => store().documentRevision)
  const [time] = useState(() => timelineTimeToMediaTime(clip, store().operationsByClip, store().currentTime))
  const video = useRef<HTMLVideoElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; handle: CropHandle; start: CropParams; x: number; y: number; sx: number; sy: number }>()
  const ratios = { free: undefined, original: source.width / source.height, ...presets }
  const mask = activePrivacy(store().operationsByClip[clip.id])
  const canvas = cropCanvas(rect)
  const changed = rect.width !== source.width || rect.height !== source.height
  const begin = (event: React.PointerEvent, handle: CropHandle) => {
    if (event.button !== 0 || !frame.current || drag.current) return
    event.stopPropagation()
    const box = frame.current.getBoundingClientRect()
    if (!box.width || !box.height) return
    frame.current.setPointerCapture?.(event.pointerId)
    drag.current = { id: event.pointerId, handle, start: rect, x: event.clientX, y: event.clientY,
      sx: source.width / box.width, sy: source.height / box.height }
  }
  const apply = () => {
    const state = store()
    if (state.documentRevision !== revision || state.selectedClipId !== clip.id || !state.beginHistoryTransaction()) {
      setError(true)
      return
    }
    const options = { recordHistory: false }
    try {
      if ((changed || initial) && !state.setClipOperationById(clip.id, 'crop', { ...rect }, changed, options)) {
        throw new Error('Invalid crop')
      }
      if (resize) state.setProjectSettings({ canvas: { ...state.projectSettings.canvas, preset: 'custom', ...canvas } }, options)
      state.commitHistoryTransaction()
      onClose()
    } catch {
      state.rollbackHistoryTransaction()
      setError(true)
    }
  }
  const fit = source.width / source.height
  const mediaStyle: React.CSSProperties = { width: '100%', height: '100%', objectFit: 'fill' }
  return <Dialog open title={t('画面裁切', 'Crop frame')} onClose={onClose} closeOnBackdrop={false}
    className="!w-[900px]" description={t('拖动边框调整范围，拖动内部移动选区。方向键微调，按住 Shift 每次移动 10 像素。',
      'Drag an edge to resize or the center to move. Use arrow keys for 1 px, or Shift for 10 px.')}>
    <div className="flex flex-col gap-4 sm:flex-row">
      <div className="flex min-w-0 flex-1 items-center justify-center rounded-md bg-black/90 p-4" style={{ minHeight: 'min(40vh, 340px)' }}>
        <div ref={frame} data-crop-frame className="relative touch-none select-none"
          style={{ width: `min(100%, ${fit * 54}vh)`, aspectRatio: String(fit) }}
          onPointerMove={event => {
            const d = drag.current
            if (d && d.id === event.pointerId) setRect(dragCrop(d.start, source, d.handle,
              (event.clientX - d.x) * d.sx, (event.clientY - d.y) * d.sy, ratios[preset]))
          }}
          onPointerUp={() => { drag.current = undefined }}
          onPointerCancel={() => { if (drag.current) setRect(drag.current.start); drag.current = undefined }}
          onLostPointerCapture={() => { drag.current = undefined }}>
          {!source.isImage && <video key={source.playbackPath || clip.filePath} ref={video} muted playsInline preload="auto"
            className="pointer-events-none absolute inset-0" style={mask ? { visibility: 'hidden' } : mediaStyle}
            src={toMediaUrl(source.playbackPath || clip.filePath)}
            onError={() => setFailed(true)} onLoadedMetadata={event => {
              setFailed(false)
              event.currentTarget.currentTime = Math.max(0, Math.min(time, event.currentTarget.duration - 0.001))
            }} />}
          {(source.isImage || mask) && <SourceSurface clip={clip} mask={mask} video={video} style={mediaStyle} />}
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            <div className="absolute" style={{ left: 100 * rect.x / source.width + '%', top: 100 * rect.y / source.height + '%',
              width: 100 * rect.width / source.width + '%', height: 100 * rect.height / source.height + '%',
              boxShadow: '0 0 0 100vmax rgba(0,0,0,.62)' }} />
          </div>
          <div role="group" tabIndex={0} aria-label={t('移动裁切框', 'Move crop')} data-crop-selection
            className="absolute cursor-move ring-1 ring-white focus-visible:outline-accent"
            style={{ left: 100 * rect.x / source.width + '%', top: 100 * rect.y / source.height + '%',
              width: 100 * rect.width / source.width + '%', height: 100 * rect.height / source.height + '%' }}
            onPointerDown={event => begin(event, 'move')}
            onKeyDown={event => {
              const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
              const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
              if (!dx && !dy) return
              event.preventDefault()
              const delta = event.shiftKey ? 10 : 1
              setRect(dragCrop(rect, source, 'move', dx * delta, dy * delta))
            }}>
            <div className="pointer-events-none absolute inset-x-1/3 inset-y-0 border-x border-white/50" />
            <div className="pointer-events-none absolute inset-y-1/3 inset-x-0 border-y border-white/50" />
            {handles.map(handle => <span key={handle} data-crop-handle={handle} aria-hidden
              className="absolute grid h-5 w-5 -translate-x-1/2 -translate-y-1/2 place-items-center"
              style={{ left: handle.includes('w') ? 0 : handle.includes('e') ? '100%' : '50%',
                top: handle.includes('n') ? 0 : handle.includes('s') ? '100%' : '50%', cursor: handle + '-resize' }}
              onPointerDown={event => begin(event, handle)}>
              <span className="h-2.5 w-2.5 rounded-[2px] bg-white shadow-[0_0_0_1px_#0007]" />
            </span>)}
          </div>
        </div>
      </div>
      <div className="space-y-4 sm:w-[232px]">
        <div>
          <p className="ui-label mb-2">{t('裁切比例', 'Aspect ratio')}</p>
          <div className="grid grid-cols-3 gap-1.5">
            {(Object.keys(ratios) as Preset[]).map(key => <Button key={key} size="sm" active={preset === key} onClick={() => {
              setPreset(key)
              const ratio = ratios[key]
              if (ratio) setRect(presetCrop(source, ratio))
            }}>{key === 'free' ? t('自由', 'Free') : key === 'original' ? t('原比例', 'Original') : key}</Button>)}
          </div>
        </div>
        <div>
          <div className="mb-2 flex items-center justify-between text-xs text-text-muted">
            <span>{t('原始画面', 'Source')}</span><span className="font-mono">{source.width} × {source.height} px</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(['x', 'y', 'width', 'height'] as const).map((key, i) => <PixelField key={key}
              label={['X', 'Y', t('宽度', 'Width'), t('高度', 'Height')][i]} value={rect[key]} min={i < 2 ? 0 : 1}
              max={key === 'x' ? source.width - rect.width : key === 'y' ? source.height - rect.height : source[key]}
              onCommit={value => setRect(editCrop(rect, source, key, value, ratios[preset]))} />)}
          </div>
        </div>
        <div>
          <p className="ui-label mb-2">{t('项目画布', 'Project canvas')}</p>
          <ToggleGroup label={t('画布处理', 'Canvas mode')} value={resize ? 'match' : 'keep'}
            onChange={mode => setResize(mode === 'match')} options={[
              { value: 'keep', label: t('保持画布', 'Keep canvas') }, { value: 'match', label: t('匹配裁切', 'Match crop') }
            ]} />
          <p className="mt-2 text-xs leading-relaxed text-text-muted">{resize
            ? t(`整个项目将改为 ${canvas.width} × ${canvas.height}，影响所有轨道。`,
              `All tracks will use a ${canvas.width} × ${canvas.height} canvas.`)
            : t('只修改当前片段，保留现有画布和构图设置。', 'Only this clip changes. Canvas and framing settings stay intact.')}</p>
        </div>
      </div>
    </div>
    {failed && <p role="alert">{t('无法显示原片预览，请检查素材。', 'Source preview unavailable. Check the media.')}</p>}
    {error && <p role="alert">{t('无法应用，请重新打开裁切工具。', 'Could not apply. Reopen the crop tool.')}</p>}
    <div className="mt-4 flex items-center gap-2">
      <Button variant="ghost" leadingIcon={<RotateCcw size={14} />} onClick={() => {
        setRect(fullFrame(source)); setPreset('free')
      }}>{t('重置裁切', 'Reset crop')}</Button>
      <div className="flex-1" />
      <Button onClick={onClose}>{t('取消', 'Cancel')}</Button>
      <Button variant="primary" onClick={apply}>{t('应用裁切', 'Apply crop')}</Button>
    </div>
  </Dialog>
}

export default function CropControl({ clip, seekTo }: { clip: TimelineClip; seekTo?: (time: number) => void }) {
  const { t } = usePreferences()
  const [open, setOpen] = useState(false)
  const crop = useProjectStore(state => activeCrop(state.operationsByClip[clip.id]))
  return <>
    <Button className="w-full" active={!!crop} leadingIcon={<Crop size={14} />} onClick={() => {
      if (!commitProjectDrafts()) return
      const state = store()
      const { start, end } = getClipTimelineRange(clip, state.operationsByClip)
      seekTo?.(state.currentTime >= start && state.currentTime < end ? state.currentTime : start)
      setOpen(true)
    }}>{t('画面裁切', 'Crop frame')}{crop && ` · ${crop.width} × ${crop.height}`}</Button>
    {open && createPortal(<CropEditor clip={clip} initial={crop} onClose={() => setOpen(false)} />, document.body)}
  </>
}
