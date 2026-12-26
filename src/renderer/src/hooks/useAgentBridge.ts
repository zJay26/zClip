import { useEffect } from 'react'
import { translate } from '../contexts/preferences'
import { useAgentUiStore } from '../stores/agent-ui-store'
import { useProjectStore } from '../stores/project-store'
import { agentUndoToken } from '../stores/agent-commands'

export function useAgentBridge() {
  useEffect(() => {
    const api = window.api
    let mounted = true
    let receivedStatus = false
    let undoAiEdit: (() => void) | undefined
    const offHistory = useProjectStore.subscribe((next, previous) => {
      if (undoAiEdit && next.toast?.action?.onSelect === undoAiEdit && next.historyPast !== previous.historyPast) {
        next.clearToast()
      }
    })
    const offStatus = api?.onMcpStatusChanged?.(status => {
      receivedStatus = true
      useAgentUiStore.getState().setMcpStatus(status)
    })
    const offActivity = api?.onAgentActivity?.(event => useAgentUiStore.getState().ingestActivity(event))
    const offUndo = useAgentUiStore.subscribe(({ lastActivity: event }, previous) => {
      if (!event || event === previous.lastActivity || event.type !== 'complete' || !event.entry.mutated) return
      const project = useProjectStore.getState()
      const history = project.historyPast
      if (!event.entry.undoToken || event.entry.undoToken !== agentUndoToken(history[history.length - 1])) return
      undoAiEdit = () => { if (useProjectStore.getState().historyPast === history) useProjectStore.getState().undo() }
      const label = event.entry.source === 'recipe' ? translate('撤销配方', 'Undo recipe') : translate('撤销 AI 修改', 'Undo AI edit')
      project.showToast(event.entry.summary, 'info', { label, onSelect: undoAiEdit })
    })
    void api?.getSettings?.()?.then(settings => {
      if (!mounted || useAgentUiStore.getState().settings) return
      const status = useAgentUiStore.getState().mcpStatus
      useAgentUiStore.setState({ settings: status ? { ...settings, mcpEnabled: status.enabled, readOnlyMode: status.readOnlyMode } : settings })
    }).catch(error => console.warn('Could not load agent settings', error))
    void api?.getMcpStatus?.()?.then(status => {
      if (mounted && !receivedStatus) useAgentUiStore.getState().setMcpStatus(status)
    }).catch(error => console.warn('Could not load MCP status', error))
    return () => {
      mounted = false
      offActivity?.()
      offUndo()
      offStatus?.()
      offHistory()
      useAgentUiStore.getState().reset()
    }
  }, [])
}
