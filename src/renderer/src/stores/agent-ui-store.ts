import { create } from 'zustand'
import type { AgentActionLogEntry, AgentActivityEvent, AgentSettings, McpServerStatus } from '@shared/agent-types'

interface AgentUiState {
  settings: AgentSettings | null
  mcpStatus: McpServerStatus | null
  activeAction: AgentActionLogEntry | null
  agentCursorTime: number | null
  agentCursorLabel: string | null
  highlightedClipIds: string[]
  highlightedSubtitleIds: string[]
  entries: AgentActionLogEntry[]
  lastActivity: AgentActivityEvent | null
  drawerOpen: boolean
  commandBarOpen: boolean
  setMcpStatus(status: McpServerStatus): void
  ingestActivity(event: AgentActivityEvent): void
  clearEntries(): void
  clearHighlights(): void
  reset(): void
}

const emptyPresence = {
  agentCursorTime: null, agentCursorLabel: null, highlightedClipIds: [], highlightedSubtitleIds: []
}
const initial = {
  ...emptyPresence, settings: null, mcpStatus: null, activeAction: null, entries: [],
  drawerOpen: false, commandBarOpen: false, lastActivity: null
}

export const useAgentUiStore = create<AgentUiState>((set, get) => {
  // Clearing or trimming the visible log must not end an in-flight action.
  const running = new Map<string, AgentActionLogEntry>()
  let cursorTimer: ReturnType<typeof setTimeout> | undefined
  let highlightTimer: ReturnType<typeof setTimeout> | undefined
  function cancelTimers() {
    clearTimeout(cursorTimer)
    clearTimeout(highlightTimer)
    cursorTimer = highlightTimer = undefined
  }
  return {
    ...initial,
    setMcpStatus(mcpStatus) {
      const settings = get().settings
      if (settings && (settings.mcpEnabled !== mcpStatus.enabled || settings.readOnlyMode !== mcpStatus.readOnlyMode)) {
        set({ mcpStatus, settings: { ...settings, mcpEnabled: mcpStatus.enabled, readOnlyMode: mcpStatus.readOnlyMode } })
      } else set({ mcpStatus })
    },
    ingestActivity({ type, entry }) {
      const state = get()
      const index = state.entries.findIndex(item => item.id === entry.id)
      const entries = index < 0 ? [entry, ...state.entries.slice(0, 99)] : state.entries.slice()
      if (index >= 0) entries[index] = entry
      let activeAction = state.activeAction
      running.delete(entry.id)
      if (type === 'start') {
        running.set(entry.id, entry)
        activeAction = entry
      } else if (activeAction?.id === entry.id) {
        activeAction = Array.from(running.values()).pop() ?? null
      }

      const focusTime = entry.focusTime ?? NaN
      const focused = Number.isFinite(focusTime)
      const agentCursorTime = focused ? focusTime : state.agentCursorTime
      const agentCursorLabel = type === 'start' || focused ? entry.tool : state.agentCursorLabel
      const wasFading = cursorTimer !== undefined
      clearTimeout(cursorTimer)
      cursorTimer = undefined
      if (agentCursorTime !== null && (type !== 'start' || (wasFading && !focused))) {
        cursorTimer = setTimeout(() => {
          cursorTimer = undefined
          set({ agentCursorTime: null, agentCursorLabel: null })
        }, 4000)
      }

      const changedBlocks = entry.affectedClipIds?.length || entry.affectedSubtitleIds?.length
      if (changedBlocks) {
        clearTimeout(highlightTimer)
        highlightTimer = setTimeout(() => {
          highlightTimer = undefined
          set({ highlightedClipIds: [], highlightedSubtitleIds: [] })
        }, 3500)
      }
      set({ entries, lastActivity: { type, entry }, activeAction, agentCursorTime, agentCursorLabel,
        ...(changedBlocks && { highlightedClipIds: entry.affectedClipIds ?? [], highlightedSubtitleIds: entry.affectedSubtitleIds ?? [] }) })
    },
    clearEntries: () => set({ entries: [], lastActivity: null }),
    clearHighlights() { cancelTimers(); set(emptyPresence) },
    reset() { cancelTimers(); running.clear(); set(initial) }
  }
})
