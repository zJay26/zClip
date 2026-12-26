// ============================================================
// IPC — 注册所有 handler
// ============================================================

import { registerMediaHandlers } from './media'
import { registerExportHandlers } from './export'
import { registerProjectHandlers } from './project'
import { registerSystemHandlers } from './system'
import type { BrowserWindow } from 'electron'
import { registerAgentHandlers } from './agent'

export function registerAllHandlers(getEditorWindow: () => BrowserWindow | null): void {
  registerAgentHandlers(getEditorWindow)
  registerMediaHandlers()
  registerExportHandlers()
  registerProjectHandlers()
  registerSystemHandlers()
}
