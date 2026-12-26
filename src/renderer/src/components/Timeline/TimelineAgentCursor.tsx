import React from 'react'
import { useAgentUiStore } from '../../stores/agent-ui-store'

export default function TimelineAgentCursor({ timeToX }: { timeToX: (time: number) => number }) {
  const time = useAgentUiStore(s => s.agentCursorTime)
  const label = useAgentUiStore(s => s.agentCursorLabel)
  if (time === null) return null
  return (
    <div className="pointer-events-none absolute inset-y-0 z-30 w-[1.5px] select-none bg-gradient-to-b from-accent-soft to-cyan-400/60"
      style={{ left: timeToX(time) }}>
      <span className="absolute left-0 top-0.5 flex max-w-36 items-center gap-1 rounded-r-xs rounded-tl-xs bg-panel px-1.5 py-0.5 text-[10px] leading-none text-accent-soft ring-1 ring-inset ring-accent/50">
        <b>AI</b>{label && <span className="truncate">{label}</span>}
      </span>
    </div>
  )
}
