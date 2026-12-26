import React from 'react'
import { Check, CircleAlert, Clock3, Command, Settings2, Trash2, Undo2 } from 'lucide-react'
import type { AgentActionLogEntry } from '@shared/agent-types'
import { usePreferences } from '../../contexts/preferences'
import { useAgentUiStore } from '../../stores/agent-ui-store'
import { useProjectStore } from '../../stores/project-store'
import { Button, Dialog } from '../ui'
import { McpStatusBadge, ReadOnlySwitch } from './AgentSettingsControls'

function ActivityRow({ entry, seekTo }: { entry: AgentActionLogEntry; seekTo: (time: number) => void }) {
  const { t, language } = usePreferences()
  const failed = entry.status === 'error'
  const running = entry.status === 'running'
  const Icon = running ? Clock3 : failed ? CircleAlert : Check
  const status = running ? t('进行中', 'Running') : failed ? t('失败', 'Failed') : t('完成', 'Complete')
  const source = entry.source === 'mcp' ? 'MCP' : entry.source === 'assistant' ? 'AI' : t('配方', 'Recipe')
  const time = new Date(entry.timestamp)
  const contents = <>
    <span className="flex items-center gap-2">
      <Icon role="img" aria-label={status} size={14} className={running ? 'text-accent' : failed ? 'text-danger' : 'text-success'} />
      <span className="rounded-xs bg-panel-muted px-1.5 py-0.5 text-[10px] font-medium text-text-secondary">{source}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-primary" title={entry.tool}>{entry.tool}</span>
      {entry.durationMs != null && <span className="shrink-0 font-mono text-[10px] tabular-nums text-text-muted">{entry.durationMs} ms</span>}
    </span>
    <span className="mt-1.5 block break-words text-xs text-text-secondary">{entry.summary}</span>
    {entry.error && <span className="block break-words text-xs text-danger">{entry.error}</span>}
    <time dateTime={entry.timestamp} title={time.toLocaleString(language)} className="mt-1 block text-[10px] tabular-nums text-text-muted">{time.toLocaleTimeString(language)}</time>
  </>
  return <li className="border-b border-border-subtle last:border-0">
    {entry.focusTime != null && Number.isFinite(entry.focusTime)
      ? <button type="button" className="block w-full rounded-sm p-2 text-left hover:bg-panel-hover focus-visible:ring-2 focus-visible:ring-accent"
          title={t('跳到时间线位置', 'Seek to timeline position')} onClick={() => seekTo(entry.focusTime!)}>{contents}</button>
      : <div className="p-2">{contents}</div>}
  </li>
}

export default function AgentActivityDrawer({ onOpenAiSettings, seekTo }: {
  onOpenAiSettings: () => void; seekTo: (time: number) => void
}) {
  const { t } = usePreferences()
  const open = useAgentUiStore(s => s.drawerOpen)
  const entries = useAgentUiStore(s => s.entries)
  const canUndo = useProjectStore(s => s.historyPast.length > 0)
  const close = () => useAgentUiStore.setState({ drawerOpen: false })
  return <Dialog open={open} onClose={close} title={t('AI 活动', 'AI activity')}
    className="ml-auto flex h-[min(640px,calc(100vh-2rem))] !w-[370px] flex-col">
    <div className="space-y-2 border-y border-border-subtle py-3">
      <McpStatusBadge compact />
      <ReadOnlySwitch />
      <div className="flex flex-wrap gap-1">
        <Button size="sm" leadingIcon={<Command size={13} />} onClick={() => useAgentUiStore.setState({ drawerOpen: false, commandBarOpen: true })}>
          {t('命令栏', 'Command bar')}
        </Button>
        <Button size="sm" leadingIcon={<Settings2 size={13} />} onClick={() => { close(); onOpenAiSettings() }}>{t('打开 AI 设置', 'AI Settings')}</Button>
        {canUndo && <Button size="sm" leadingIcon={<Undo2 size={13} />} onClick={() => useProjectStore.getState().undo()}>{t('撤销上一步', 'Undo last')}</Button>}
        <Button size="sm" variant="ghost" disabled={!entries.length}
          leadingIcon={<Trash2 size={13} />} onClick={() => useAgentUiStore.getState().clearEntries()}>{t('清空记录', 'Clear')}</Button>
      </div>
    </div>
    {entries.length ? <ul className="min-h-0 flex-1 overflow-y-auto py-1">{entries.map(entry => <ActivityRow key={entry.id} entry={entry} seekTo={seekTo} />)}</ul>
      : <div className="m-auto max-w-64 py-6 text-center">
          <p className="text-sm font-medium text-text-primary">{t('暂无 AI 活动', 'No AI activity yet')}</p>
          <p className="mt-1.5 text-xs leading-relaxed text-text-muted">{t('按 Ctrl+K 运行离线配方，或在设置中连接助手。', 'Press Ctrl+K for offline recipes, or connect an assistant in Settings.')}</p>
        </div>}
  </Dialog>
}
