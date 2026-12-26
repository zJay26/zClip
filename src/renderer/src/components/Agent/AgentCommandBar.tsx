import React, { useRef, useState } from 'react'
import { Captions, Download, FoldHorizontal, LoaderCircle, Scissors, Search, Send, Settings2, Undo2, Volume2, Film } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import type { AssistantRunResult } from '@shared/agent-types'
import { getTopmostVideoClipAtTime } from '@shared/timeline-utils'
import { usePreferences } from '../../contexts/preferences'
import { recipes, recipeUnavailable, runRecipe, type RecipeId } from '../../lib/agent-recipes'
import { formatTime } from '../../lib/utils'
import { agentUndoToken } from '../../stores/agent-commands'
import { useAgentUiStore } from '../../stores/agent-ui-store'
import { useProjectStore } from '../../stores/project-store'
import type { ProjectSnapshot } from '../../stores/project-store-types'
import { Button, Dialog } from '../ui'

const icons = { 'remove-silences': Scissors, 'split-scenes': Film, 'normalize-loudness': Volume2,
  'remove-gaps': FoldHorizontal, 'transcribe-subtitles': Captions, 'export-srt': Download }

function AnchorChips({ insert }: { insert: (anchor: string) => void }) {
  const time = useProjectStore(s => formatTime(s.currentTime))
  const selected = useProjectStore(s => s.selectedClipIds.length)
  const name = useProjectStore(s => {
    const clip = getTopmostVideoClipAtTime(s.clips, s.operationsByClip, s.currentTime) ?? s.clips[0]
    return clip?.filePath.split(/[\\/]/).pop()
  })
  const anchors = [{ text: '@playhead', detail: time }]
  if (selected) anchors.push({ text: '@selected', detail: String(selected) })
  if (name) anchors.push({ text: '@clip:' + (/^[\w.-]+$/.test(name) ? name : '"' + name + '"'), detail: '' })
  return <div className="flex flex-wrap gap-1.5">
    {anchors.map(({ text, detail }) => <button type="button" key={text} onClick={() => insert(text)} title={text}
      className="max-w-full truncate rounded-xs bg-panel-muted px-2 py-1 font-mono text-[10px] text-text-secondary hover:text-accent">
      {text}{detail && <span className="ml-1.5 text-text-muted">{detail}</span>}
    </button>)}
  </div>
}

export default function AgentCommandBar({ onOpenAiSettings }: { onOpenAiSettings: () => void }) {
  const { t } = usePreferences()
  const open = useAgentUiStore(s => s.commandBarOpen)
  const enabled = useAgentUiStore(s => !!s.settings?.assistant.enabled)
  const activeTool = useAgentUiStore(s => s.activeAction?.source === 'assistant' ? s.activeAction.tool : '')
  const context = useProjectStore(useShallow(s => ({ clips: s.clips, selectedClipId: s.selectedClipId,
    subtitles: s.subtitles, linkedGroups: s.linkedGroups })))
  const history = useProjectStore(s => s.historyPast)
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<RecipeId | null>(null)
  const [busy, setBusy] = useState<RecipeId | 'assistant' | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<AssistantRunResult | null>(null)
  const [undo, setUndo] = useState<{ history: ProjectSnapshot[]; count: number } | null>(null)
  const search = query.trim().toLowerCase()
  const filtered = recipes.filter(r => [r.id, ...r.title, ...r.description].some(text => text.toLowerCase().includes(search)))
  const available = filtered.filter(r => !recipeUnavailable(r.id, context))
  const active = available.find(r => r.id === cursor) ?? available[0]
  const close = () => useAgentUiStore.setState({ commandBarOpen: false })

  function insert(anchor: string) {
    const field = input.current
    if (!field) return
    const left = query.slice(0, field.selectionStart ?? query.length)
    const right = query.slice(field.selectionEnd ?? query.length)
    const prefix = left + (left && !/\s$/.test(left) ? ' ' : '') + anchor
    const separator = /^\s/.test(right) ? '' : ' '
    setQuery(prefix + separator + right)
    field.focus()
    requestAnimationFrame(() => field.setSelectionRange(prefix.length + separator.length, prefix.length + separator.length))
  }
  async function run(action: RecipeId | 'assistant') {
    if (pending.current || (action === 'assistant' && (!enabled || !query.trim()))) return
    pending.current = true
    setBusy(action)
    setNotice('')
    setError('')
    setResult(null)
    setUndo(null)
    try {
      if (action !== 'assistant') {
        const entry = await runRecipe(action)
        if (entry.error) setError(entry.error)
        else setNotice(entry.summary)
        return
      }
      // Only consecutive snapshots created by this run can be reverted together.
      const tokens = new Set<string>()
      const off = useAgentUiStore.subscribe(({ lastActivity }, previous) => {
        if (lastActivity === previous.lastActivity || lastActivity?.type !== 'complete') return
        const entry = lastActivity.entry
        if (entry.source === 'assistant' && entry.mutated && entry.undoToken) tokens.add(entry.undoToken)
      })
      try {
        const reply = await window.api.runAssistantPrompt({ prompt: query.trim() })
        setResult(reply)
        if (!reply.ok) setError(reply.error || t('助手执行失败', 'Assistant run failed'))
        const past = useProjectStore.getState().historyPast
        let count = 0
        while (count < past.length && tokens.has(agentUndoToken(past[past.length - 1 - count]) ?? '')) count++
        if (reply.mutated && count) setUndo({ history: past, count })
      } finally { off() }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      pending.current = false
      setBusy(null)
    }
  }
  function handleKeys(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault()
      void run('assistant')
    } else if (e.target === input.current && !e.altKey && !e.ctrlKey && !e.metaKey && available.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const index = available.indexOf(active)
        const next = available[(index + (e.key === 'ArrowDown' ? 1 : -1) + available.length) % available.length]
        setCursor(next.id)
        document.getElementById('recipe-' + next.id)?.scrollIntoView?.({ block: 'nearest' })
      } else if (e.key === 'Enter' && !e.repeat) {
        e.preventDefault()
        void run(active.id)
      }
    }
  }
  const listTitle = t('离线快捷配方', 'Offline quick recipes')
  return <Dialog open={open} title={t('命令栏', 'Command bar')} onClose={close} initialFocusRef={input} className="!w-[520px]">
    <div className="space-y-3" onKeyDown={handleKeys}>
      <label className="flex items-center gap-2 rounded-sm border border-border-subtle bg-panel-muted px-3 focus-within:border-accent">
        <Search size={15} aria-hidden className="text-text-muted" />
        <input ref={input} role="combobox" aria-controls="command-recipes" aria-expanded={true} aria-autocomplete="list"
          aria-activedescendant={active && 'recipe-' + active.id} aria-label={t('查找配方或输入指令', 'Find a recipe or enter a prompt')}
          placeholder={enabled ? t('查找配方或输入 AI 指令…', 'Find a recipe or enter an AI prompt…') : t('查找配方…', 'Find a recipe…')}
          value={query} onChange={e => { setQuery(e.target.value); setCursor(null) }}
          className="min-w-0 flex-1 bg-transparent py-2 text-sm text-text-primary outline-none" />
      </label>
      <AnchorChips insert={insert} />
      <section>
        <h3 className="mb-1 text-xs font-medium text-text-secondary">{listTitle}</h3>
        <div id="command-recipes" role="listbox" aria-label={listTitle} className="max-h-[40vh] overflow-y-auto">
          {filtered.map(recipe => {
            const hint = recipeUnavailable(recipe.id, context)
            const Icon = busy === recipe.id ? LoaderCircle : icons[recipe.id]
            return <button type="button" role="option" id={'recipe-' + recipe.id} key={recipe.id}
              aria-selected={active?.id === recipe.id} disabled={!!hint || !!busy} tabIndex={-1}
              onMouseEnter={() => { if (!hint) setCursor(recipe.id) }} onClick={() => void run(recipe.id)}
              className="flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left aria-selected:bg-panel-hover disabled:opacity-55">
              <Icon size={15} aria-hidden className={busy === recipe.id ? 'animate-spin text-accent' : 'text-text-secondary'} />
              <span className="min-w-0"><span className="block text-xs font-medium text-text-primary">{t(recipe.title[0], recipe.title[1])}</span>
                <span className="block text-[11px] text-text-muted">{t(recipe.description[0], recipe.description[1])}{hint && ' · ' + hint}</span></span>
            </button>
          })}
        </div>
        {!filtered.length && <p className="py-2 text-xs text-text-muted">{t('没有匹配的配方', 'No matching recipes')}</p>}
      </section>
      <div className="space-y-2 border-t border-border-subtle pt-2">
        {enabled ? <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" leadingIcon={<Send size={13} />} disabled={!!busy || !query.trim()} onClick={() => void run('assistant')}>
            {t('发送给 AI 助手', 'Run with AI')} <kbd className="ml-1 text-[10px]">Ctrl+Enter</kbd>
          </Button>
          {busy === 'assistant' && <>
            <span role="status" className="flex items-center gap-1 text-xs text-text-secondary"><LoaderCircle size={13} className="animate-spin" />
              {activeTool || t('助手执行中…', 'Assistant running…')}</span>
            <Button size="sm" onClick={() => void window.api.cancelAssistantPrompt().catch(reason => setError(String(reason)))}>{t('取消', 'Cancel')}</Button>
          </>}
        </div> : <p className="text-[11px] leading-relaxed text-text-muted">
          {t('离线配方无需密钥。启用 AI 助手或外部 MCP 客户端：', 'Offline recipes need no key. Enable AI or external MCP agents in ')}
          <button type="button" className="inline-flex items-center gap-1 text-accent" onClick={() => { close(); onOpenAiSettings() }}>
            <Settings2 size={12} />{t('设置 → AI 与 MCP', 'Settings → AI & MCP')}
          </button>
        </p>}
        {!!result?.steps.length && <ol className="max-h-28 overflow-auto text-[11px] text-text-secondary">
          {result.steps.map((step, i) => <li key={i} className={step.ok ? '' : 'text-danger'}><code>{step.tool}</code> · {step.summary}</li>)}
        </ol>}
        {(result?.reply || notice) && <p role="status" className="select-text whitespace-pre-wrap break-words text-xs text-text-primary">{result?.reply || notice}</p>}
        {error && <p role="alert" className="select-text break-words text-xs text-danger">{error}</p>}
        {undo && undo.history === history && <Button size="sm" leadingIcon={<Undo2 size={13} />} onClick={() => {
          if (useProjectStore.getState().historyPast === undo.history) {
            for (let i = 0; i < undo.count; i++) useProjectStore.getState().undo()
          }
          setUndo(null)
        }}>{t('撤销', 'Undo')}</Button>}
      </div>
    </div>
  </Dialog>
}
