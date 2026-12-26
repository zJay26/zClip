import React, { useEffect, useRef } from 'react'
import type { PrivacyParams, SubtitleCue, TransformParams } from '@shared/types'
import { useProjectStore } from '../../stores/project-store'
import { commitProjectDrafts } from '../../stores/project-drafts'
import { usePreferences } from '../../contexts/preferences'
import { clamp } from '../../lib/utils'

const store = useProjectStore.getState

function usePositionDrag(start: (element: HTMLElement) => (dx: number, dy: number) => void) {
  const current = useRef<{ id: number; x: number; y: number; move: ReturnType<typeof start> }>()
  const finish = () => {
    if (current.current) store().commitHistoryTransaction()
    current.current = undefined
  }
  useEffect(() => finish, [])
  return {
    onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
      if (event.button !== 0 || current.current) return
      event.preventDefault()
      event.stopPropagation()
      if (!commitProjectDrafts()) return
      const move = start(event.currentTarget)
      if (!store().beginHistoryTransaction()) return
      event.currentTarget.setPointerCapture?.(event.pointerId)
      current.current = { id: event.pointerId, x: event.clientX, y: event.clientY, move }
    },
    onPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
      const d = current.current
      if (d && d.id === event.pointerId) d.move(event.clientX - d.x, event.clientY - d.y)
    },
    onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish
  }
}

export function TitleLayer({ cue, canvasHeight, playing }: { cue: SubtitleCue; canvasHeight: number; playing: boolean }) {
  const title = cue.title!
  const move = usePositionDrag(element => {
    const { width, height } = element.parentElement!.getBoundingClientRect()
    store().selectSubtitle(cue.id)
    return (dx, dy) => store().updateSubtitle(cue.id, { title: {
      ...title, x: clamp(title.x + dx * 100 / width, 0, 100), y: clamp(title.y + dy * 100 / height, 0, 100)
    } }, { recordHistory: false })
  })
  return <button type="button" data-preview-title={cue.id} {...move}
    onClick={() => { if (commitProjectDrafts()) store().selectSubtitle(cue.id) }}
    className="absolute z-10 max-w-full touch-none whitespace-pre-wrap break-words text-center leading-tight focus-visible:outline focus-visible:outline-accent"
    style={{
      left: `${title.x}%`, top: `${title.y}%`, transform: 'translate(-50%, -50%)',
      cursor: 'move', pointerEvents: playing ? 'none' : 'auto',
      fontSize: `${100 * title.fontSize / canvasHeight}cqh`, fontWeight: title.bold ? 700 : 400, color: title.fontColor,
      backgroundColor: title.backgroundColor + Math.round(title.backgroundOpacity * 2.55).toString(16).padStart(2, '0')
    }}>{cue.text}</button>
}

export function PrivacyHandle({ clipId, transform, mask }: { clipId: string; transform: TransformParams; mask: PrivacyParams }) {
  const { t } = usePreferences()
  const move = usePositionDrag(element => {
    const { clientWidth: width, clientHeight: height } = element.parentElement!
    const angle = transform.rotation * Math.PI / 180
    return (dx, dy) => {
      const x = dx / transform.scale * (transform.flipX ? -1 : 1)
      const y = dy / transform.scale * (transform.flipY ? -1 : 1)
      store().setClipOperationById(clipId, 'privacy', {
        x: clamp(Math.round(mask.x + (x * Math.cos(angle) + y * Math.sin(angle)) * 100 / width), 0, 100 - mask.width),
        y: clamp(Math.round(mask.y + (y * Math.cos(angle) - x * Math.sin(angle)) * 100 / height), 0, 100 - mask.height)
      }, true, { recordHistory: false })
    }
  })
  return <button type="button" {...move} data-preview-mask-handle
    aria-label={t('拖动调整遮挡区域', 'Drag to position the privacy region')}
    className="absolute cursor-move touch-none border border-dashed border-white shadow-[0_0_0_1px_#0007] focus-visible:ring-2 focus-visible:ring-accent"
    style={{ left: `${mask.x}%`, top: `${mask.y}%`, width: `${mask.width}%`, height: `${mask.height}%` }} />
}
