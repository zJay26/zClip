import React, { useEffect, useRef } from 'react'
import type { SubtitleCue } from '@shared/types'
import { retimeSubtitle } from '@shared/subtitle-utils'
import { useProjectStore } from '../../stores/project-store'

interface Props { cue: SubtitleCue; pixelsPerSecond: number; selected: boolean; agentHighlighted?: boolean }
interface Drag { cue: SubtitleCue; x: number; pointer: number; edge?: string; active: boolean }

function TimelineSubtitleBlock({ cue, pixelsPerSecond, selected, agentHighlighted }: Props) {
  const drag = useRef<Drag | null>(null)
  const store = useProjectStore.getState
  function finish() {
    if (drag.current?.active) store().commitHistoryTransaction()
    drag.current = null
  }
  useEffect(() => finish, [])
  function move(event: React.PointerEvent) {
    const initial = drag.current
    if (!initial || initial.pointer !== event.pointerId) return
    const dx = event.clientX - initial.x
    if (!initial.active) {
      if (Math.abs(dx) < 2 || !store().beginHistoryTransaction()) return
      initial.active = true
    }
    const original = initial.cue
    const delta = dx / pixelsPerSecond
    const shift = initial.edge ? 0 : Math.max(-original.startTime, delta)
    const start = initial.edge === 'left' ? Math.max(0, Math.min(original.endTime - 0.001, original.startTime + delta)) : original.startTime + shift
    const end = initial.edge === 'right' ? Math.max(original.startTime + 0.001, original.endTime + delta) : original.endTime + shift
    store().updateSubtitle(original.id, retimeSubtitle(original, start, end, shift), { recordHistory: false })
  }
  return <button type="button" aria-pressed={selected} title={cue.text}
    className={`absolute inset-y-1 touch-none cursor-grab truncate rounded-xs border border-accent/50 bg-panel px-2 text-left text-[11px] text-accent-soft outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing ${agentHighlighted ? 'z-10 ring-2 ring-accent/80' : selected ? 'z-10 ring-2 ring-accent' : ''}`}
    style={{ left: cue.startTime * pixelsPerSecond, width: Math.max(2, (cue.endTime - cue.startTime) * pixelsPerSecond) }}
    onClick={() => store().selectSubtitle(cue.id)}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return
      store().selectSubtitle(cue.id)
      drag.current = { cue, pointer: event.pointerId, x: event.clientX, edge: (event.target as HTMLElement).dataset.edge, active: false }
      event.currentTarget.setPointerCapture?.(event.pointerId)
    }}
    onPointerMove={move} onLostPointerCapture={finish} onPointerUp={finish} onPointerCancel={finish}>
    <span data-edge="left" className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize hover:bg-accent/50" />
    {cue.text}
    <span data-edge="right" className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize hover:bg-accent/50" />
  </button>
}

export default React.memo(TimelineSubtitleBlock)
