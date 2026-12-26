import React from 'react'
import { MotionConfig } from 'motion/react'
import AppLayout from './components/Layout/AppLayout'
import { PreferencesProvider } from './contexts/preferences'
import { useUiPerformance } from './hooks/useUiPerformance'
import { useAgentBridge } from './hooks/useAgentBridge'
import { executeAgentCommand } from './stores/agent-commands'

const App: React.FC = () => {
  useUiPerformance()
  useAgentBridge()
  React.useEffect(() => {
    if (!window.api?.sendAgentCommandResponse) return
    const requests = new Map<string, AbortController>()
    const offCancel = window.api.onAgentCommandCancel?.(id => requests.get(id)?.abort())
    const offRequest = window.api.onAgentCommandRequest?.(async (requestId, command) => {
      const controller = new AbortController()
      requests.set(requestId, controller)
      try {
        const result = await executeAgentCommand(command, { signal: controller.signal })
        if (!controller.signal.aborted) window.api.sendAgentCommandResponse(requestId, result)
      } finally { requests.delete(requestId) }
    })
    return () => {
      offCancel?.()
      offRequest?.()
      requests.forEach(controller => controller.abort())
    }
  }, [])
  return (
    <PreferencesProvider>
      <MotionConfig reducedMotion="user" transition={{ type: 'spring', bounce: 0, duration: 0.34 }}>
        <AppLayout />
      </MotionConfig>
    </PreferencesProvider>
  )
}

export default App
