import React, { useRef, useState } from 'react'
import type { AgentSettings, AgentSettingsUpdate } from '@shared/agent-types'
import { usePreferences } from '../../contexts/preferences'
import { useAgentUiStore } from '../../stores/agent-ui-store'

export async function receiveSettings(request: Promise<AgentSettings>) {
  const settings = await request
  useAgentUiStore.setState({ settings })
}

export async function updateSettings(patch: AgentSettingsUpdate) {
  try {
    await receiveSettings(window.api.updateSettings(patch))
  } catch (error) {
    // A valid port can be saved before the OS reports that it is already in use.
    await window.api.getSettings?.()?.then(settings => useAgentUiStore.setState({ settings })).catch(() => {})
    throw error
  }
}

/** Keep a pending native picker or IPC write from being submitted a second time. */
export function useAgentOperation() {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(work: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return { busy, run, error }
}

export function SettingSwitch({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean
}) {
  return <label className="flex min-h-8 cursor-pointer items-center justify-between gap-3 text-xs font-medium text-text-primary">
    {label}
    <input type="checkbox" role="switch" className="peer sr-only" checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)} />
    <span aria-hidden className="relative h-4 w-7 shrink-0 rounded-full bg-text-muted/50 after:absolute after:left-0.5 after:top-0.5 after:h-3 after:w-3 after:rounded-full after:bg-white peer-checked:bg-accent peer-checked:after:translate-x-3 peer-focus-visible:ring-2 peer-focus-visible:ring-accent peer-focus-visible:ring-offset-1 peer-disabled:opacity-50" />
  </label>
}

export function ReadOnlySwitch() {
  const { t } = usePreferences()
  const readOnly = useAgentUiStore(s => s.settings?.readOnlyMode ?? s.mcpStatus?.readOnlyMode)
  const { busy, error, run } = useAgentOperation()
  return <div>
    <SettingSwitch label={t('只读模式', 'Read-only')} checked={!!readOnly} disabled={busy || readOnly === undefined}
      onChange={readOnlyMode => void run(() => updateSettings({ readOnlyMode }))} />
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
  </div>
}

export function McpStatusBadge({ compact = false }: { compact?: boolean }) {
  const { t } = usePreferences()
  const status = useAgentUiStore(s => s.mcpStatus)
  if (status?.lastError) return <span role="alert" className="break-words rounded-xs bg-danger/10 px-2 py-1 text-xs text-danger">{status.lastError}</span>
  const address = compact ? '127.0.0.1:' + status?.port : status?.url
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 font-mono text-[10px] ${status?.running ? 'bg-success/10 text-success' : 'bg-panel-muted text-text-muted'}`}>
    <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
    {status?.running ? (compact ? address : t('运行中', 'Running') + ' · ' + address) : t('已关闭', 'Stopped')}
  </span>
}
