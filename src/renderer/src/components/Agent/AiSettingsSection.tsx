import React, { useEffect, useRef, useState } from 'react'
import { Copy, FolderPlus, LockKeyhole, Trash2 } from 'lucide-react'
import type { AgentSettings, McpClientConfigs, TranscriptionConfig, TranscriptionEngineKind, TranscriptionEngineStatus } from '@shared/agent-types'
import type { AssistantConnectionTestResult } from '@shared/agent-types'
import { usePreferences } from '../../contexts/preferences'
import { useAgentUiStore } from '../../stores/agent-ui-store'
import { Button, ToggleGroup } from '../ui'
import { McpStatusBadge, ReadOnlySwitch, receiveSettings, SettingSwitch, updateSettings, useAgentOperation } from './AgentSettingsControls'

const fieldClass = 'min-w-0 w-full rounded-sm border border-border-subtle bg-panel-muted px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent'
const hintClass = 'text-[11px] leading-relaxed text-text-muted'
const clients: Array<{ value: keyof McpClientConfigs; label: string }> = [
  { value: 'claudeCode', label: 'Claude Code' }, { value: 'codex', label: 'Codex' }, { value: 'cursor', label: 'Cursor' },
  { value: 'claudeDesktop', label: 'Claude Desktop' }, { value: 'streamableHttp', label: 'HTTP' }
]

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="space-y-2.5 border-b border-border-subtle py-4 last:border-0">
    <h3 className="text-[13px] font-semibold text-text-primary">{title}</h3>{children}
  </section>
}

function Field({ label, value, onChange, placeholder, children, disabled }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; children?: React.ReactNode; disabled?: boolean
}) {
  return <div className="flex items-end gap-1.5">
    <label className="min-w-0 flex-1 space-y-1">
      <span className="block text-[11px] text-text-secondary">{label}</span>
      <input className={fieldClass} value={value} placeholder={placeholder} disabled={disabled} onChange={e => onChange(e.target.value)} />
    </label>{children}
  </div>
}

function ErrorMessage({ error }: { error: string }) {
  return error ? <p role="alert" className="break-words text-xs text-danger">{error}</p> : null
}

function ClientSetup() {
  const { t } = usePreferences()
  const [client, setClient] = useState<keyof McpClientConfigs>('claudeCode')
  const [configs, setConfigs] = useState<McpClientConfigs | null>(null)
  const [copied, setCopied] = useState<keyof McpClientConfigs | null>(null)
  const [loadError, setLoadError] = useState('')
  const { error, run, busy } = useAgentOperation()
  const url = useAgentUiStore(s => s.mcpStatus?.url)
  const preview = useAgentUiStore(s => s.mcpStatus?.tokenPreview)
  useEffect(() => {
    let current = true
    setConfigs(null)
    setCopied(null)
    setLoadError('')
    void window.api?.getMcpClientConfigs?.()?.then(result => { if (current) setConfigs(result) })
      .catch(reason => { if (current) setLoadError(String(reason)) })
    return () => { current = false }
  }, [url, preview])
  const snippet = configs?.[client]
  return <div className="space-y-2 pt-2">
    <h4 className="text-xs font-medium">{t('客户端一键配置', 'Client Setup')}</h4>
    <ToggleGroup label={t('MCP 客户端', 'MCP client')} options={clients} value={client}
      onChange={value => { setClient(value); setCopied(null) }} />
    {snippet ? <pre className="max-h-32 select-text overflow-auto rounded-sm bg-panel-muted p-2.5 font-mono text-[11px] text-text-secondary">{snippet}</pre>
      : client === 'streamableHttp' && configs && <p className={hintClass}>{t('启用 MCP 后可复制 HTTP 配置。', 'Enable MCP to copy the HTTP configuration.')}</p>}
    <Button size="sm" disabled={!snippet || busy} leadingIcon={<Copy aria-hidden size={13} />}
      onClick={() => void run(async () => { await window.api.copyMcpClientConfig(client); setCopied(client) })}>
      {copied === client ? t('已复制', 'Copied') : t('复制配置', 'Copy')}
    </Button>
    <ErrorMessage error={loadError || error} />
  </div>
}

function LocalServer({ settings }: { settings: AgentSettings }) {
  const { t } = usePreferences()
  const preview = useAgentUiStore(s => s.mcpStatus?.tokenPreview)
  const [portDraft, setPortDraft] = useState<string | null>(null)
  const { busy, error, run } = useAgentOperation()
  const port = portDraft ?? String(settings.mcpPort)
  const validPort = /^\d+$/.test(port) && (+port === 0 || (+port >= 1024 && +port <= 65535))
  return <Section title={t('本地 MCP 服务', 'Local MCP Server')}>
    <p className={hintClass}>{t(
      '让 Codex 等外部客户端直接剪辑当前项目。启用服务、授权素材与输出文件夹，再复制下方配置。只读模式可试剪和查看合成帧。实际编辑和导出需关闭只读。无需配置应用内助手或转录引擎。',
      'Edit the open project from Codex or another MCP client. Enable the server, authorize media and output folders, then copy the configuration below. Read-only mode supports simulations and frame previews. Disable it to apply edits and export. No in-app assistant or transcription engine is required.'
    )}</p>
    <McpStatusBadge />
    <SettingSwitch label={t('启用 MCP 服务', 'Enable MCP server')} checked={settings.mcpEnabled} disabled={busy}
      onChange={mcpEnabled => void run(() => updateSettings({ mcpEnabled }))} />
    <ReadOnlySwitch />
    <div className="flex items-end gap-2">
      <div className="w-44"><Field label={t('端口（0 自动，1024–65535）', 'Port (0 auto, 1024–65535)')} value={port} disabled={busy} onChange={setPortDraft} /></div>
      <Button size="sm" disabled={busy || !validPort || portDraft === null} onClick={() => void run(async () => {
        await updateSettings({ mcpPort: Number(port) })
        setPortDraft(null)
      })}>{t('应用端口', 'Apply port')}</Button>
    </div>
    <div className="flex items-center gap-2">
      <Button size="sm" disabled={busy} onClick={() => void run(async () => {
        useAgentUiStore.getState().setMcpStatus(await window.api.rotateMcpToken())
      })}>{t('轮换令牌', 'Rotate token')}</Button>
      {preview && <code className="text-xs text-text-muted">{preview}</code>}
    </div>
    <ErrorMessage error={error} />
    <ClientSetup />
  </Section>
}

function AuthorizedFolders({ directories }: { directories: string[] }) {
  const { t } = usePreferences()
  const { busy, run, error } = useAgentOperation()
  return <Section title={t('授权文件夹', 'Authorized AI Folders')}>
    <p className={hintClass}>{t('已连接的客户端可查看授权目录、列出素材，并在允许编辑时导入素材或写入新文件。当前项目中已打开的片段仍可读取。',
      'Connected clients can discover authorized folders and list media. With editing enabled, they can import media and write new files there. Clips in the open project remain readable.')}</p>
    {directories.map(dir => <div key={dir} className="flex items-center justify-between gap-2 rounded-sm bg-panel-muted px-2">
      <span className="min-w-0 break-all font-mono text-[11px] text-text-secondary">{dir}</span>
      <Button size="sm" variant="ghost" aria-label={t('移除 ', 'Remove ') + dir} disabled={busy}
        onClick={() => void run(() => receiveSettings(window.api.removeAllowedDirectory(dir)))}><Trash2 aria-hidden size={13} /></Button>
    </div>)}
    <Button size="sm" disabled={busy} leadingIcon={<FolderPlus aria-hidden size={13} />}
      onClick={() => void run(() => receiveSettings(window.api.addAllowedDirectory()))}>{t('添加文件夹…', 'Add folder…')}</Button>
    <ErrorMessage error={error} />
  </Section>
}

function Transcription({ config }: { config: TranscriptionConfig }) {
  const { t } = usePreferences()
  const [draft, setDraft] = useState<Partial<TranscriptionConfig>>({})
  const [result, setResult] = useState<TranscriptionEngineStatus | null>(null)
  const { busy, error, run } = useAgentOperation()
  const dirty = Object.keys(draft).length > 0
  function edit(field: keyof TranscriptionConfig, value: string) {
    setDraft(current => ({ ...current, [field]: value }))
    setResult(null)
  }
  async function save() {
    if (!dirty) return
    await updateSettings({ transcription: draft })
    setDraft({})
  }
  const paths = [
    ['whisperCppPath', t('Whisper.cpp 程序', 'Whisper.cpp binary')],
    ['modelPath', t('模型文件', 'Model file')],
    ['whisperCliPath', t('Whisper CLI 程序', 'Whisper CLI binary')]
  ] as const
  return <Section title={t('本地语音转录', 'Local Transcription (ASR)')}>
    <fieldset disabled={busy} className="min-w-0 space-y-2">
      <label className="flex items-center justify-between gap-2 text-xs font-medium">
        {t('转录引擎', 'Transcription engine')}
        <select className={fieldClass + ' max-w-44'} value={config.engine}
          onChange={e => {
            const engine = e.target.value as TranscriptionEngineKind
            setResult(null)
            void run(() => updateSettings({ transcription: { engine } }))
          }}>
          <option value="auto">{t('自动检测', 'Auto')}</option>
          {['whisper-cpp', 'whisper-cli', 'local-http'].map(kind => <option key={kind}>{kind}</option>)}
        </select>
      </label>
      {paths.map(([field, label]) => <Field key={field} label={label} value={draft[field] ?? config[field]} onChange={value => edit(field, value)}>
        <Button size="sm" aria-label={t('浏览', 'Browse ') + label} onClick={() => void run(async () => {
          const path = await (field === 'modelPath' ? window.api.pickTranscriptionModel() : window.api.pickTranscriptionBinary())
          if (path) edit(field, path)
        })}>{t('浏览…', 'Browse…')}</Button>
      </Field>)}
      <Field label={t('本地 HTTP 地址', 'Local HTTP URL')} value={draft.localHttpUrl ?? config.localHttpUrl}
        onChange={value => edit('localHttpUrl', value)} />
      <p className={hintClass}>{t('仅限本机回环地址，例如 127.0.0.1 或 localhost。', 'Loopback only, such as 127.0.0.1 or localhost.')}</p>
      <Field label={t('默认语言', 'Default language')} placeholder="auto, zh, en" value={draft.language ?? config.language}
        onChange={value => edit('language', value)} />
      <div className="flex gap-2">
        <Button size="sm" disabled={!dirty} onClick={() => void run(save)}>{t('保存转录设置', 'Save ASR settings')}</Button>
        <Button size="sm" onClick={() => void run(async () => { await save(); setResult(await window.api.detectTranscriptionEngines()) })}>
          {t('检测引擎', 'Detect')}
        </Button>
      </div>
    </fieldset>
    {result && <ul aria-live="polite" className="flex flex-wrap gap-1.5">{result.engines.map(engine =>
      <li key={engine.kind} title={engine.detail} className={`rounded-xs px-2 py-1 text-[10px] ${engine.available ? 'bg-success/10 text-success' : 'bg-panel-muted text-text-muted'}`}>
        {engine.kind} · {engine.available ? t('可用', 'Available') : t('不可用', 'Unavailable')}
      </li>)}</ul>}
    <ErrorMessage error={error} />
  </Section>
}

function Assistant({ assistant }: { assistant: AgentSettings['assistant'] }) {
  const { t } = usePreferences()
  const { busy, error, run } = useAgentOperation()
  const [draft, setDraft] = useState<Partial<Pick<typeof assistant, 'baseUrl' | 'model'>>>({})
  const keyInput = useRef<HTMLInputElement>(null)
  const [hasDraftKey, setHasDraftKey] = useState(false)
  const [connection, setConnection] = useState<AssistantConnectionTestResult | null>(null)
  const [testing, setTesting] = useState(false)
  useEffect(() => { setConnection(null) }, [draft, assistant.baseUrl, assistant.model, assistant.hasApiKey, assistant.enabled])
  function takeKey() {
    const value = keyInput.current?.value ?? ''
    if (keyInput.current) keyInput.current.value = ''
    setHasDraftKey(false)
    return value
  }
  return <Section title={t('应用内 AI 助手（可选）', 'In-App AI Assistant (Optional)')}>
    <fieldset disabled={busy} className="min-w-0 space-y-2">
      <SettingSwitch label={t('启用应用内 AI 助手', 'Enable in-app AI assistant')} checked={assistant.enabled}
        onChange={enabled => void run(() => updateSettings({ assistant: { enabled } }))} />
      <Field label={t('服务地址', 'Base URL')} placeholder="http://127.0.0.1:11434/v1" value={draft.baseUrl ?? assistant.baseUrl}
        onChange={baseUrl => setDraft(current => ({ ...current, baseUrl }))} />
      <Field label={t('模型', 'Model')} placeholder="qwen2.5:14b" value={draft.model ?? assistant.model}
        onChange={model => setDraft(current => ({ ...current, model }))} />
      <Button size="sm" disabled={!Object.keys(draft).length} onClick={() => void run(async () => {
        await updateSettings({ assistant: draft })
        setDraft({})
      })}>{t('保存助手设置', 'Save assistant settings')}</Button>
      <div className="flex items-center gap-2">
        <Button size="sm" loading={testing} disabled={!assistant.baseUrl || !!Object.keys(draft).length || hasDraftKey}
          onClick={() => void run(async () => {
            setConnection(null)
            setTesting(true)
            try { setConnection(await window.api.testAssistantConnection()) } finally { setTesting(false) }
          })}>
          {t('测试连接', 'Test connection')}
        </Button>
        {connection && <span role="status" className={`rounded-xs px-2 py-1 text-[11px] ${connection.ok ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'}`}>
          {connection.ok ? t('已连接', 'Connected') : connection.message} · {connection.latencyMs} ms
        </span>}
      </div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <label htmlFor="assistant-api-key">API Key</label>
        {assistant.hasApiKey && <span className="flex items-center gap-1 rounded-xs bg-success/10 px-2 py-1 text-[10px] text-success">
          <LockKeyhole size={11} />{t('已加密存储', 'Stored encrypted')}</span>}
      </div>
      <input ref={keyInput} id="assistant-api-key" type="password" autoComplete="new-password" spellCheck={false} maxLength={16384}
        className={fieldClass} onChange={e => { setHasDraftKey(!!e.target.value.trim()); setConnection(null) }} />
      <div className="flex gap-2">
        <Button size="sm" disabled={!hasDraftKey} onClick={() => void run(() => receiveSettings(window.api.setAssistantApiKey(takeKey())))}>
          {t('保存密钥', 'Save key')}</Button>
        <Button size="sm" disabled={!assistant.hasApiKey} onClick={() => void run(async () => {
          takeKey()
          await receiveSettings(window.api.clearAssistantApiKey())
        })}>{t('清除密钥', 'Clear key')}</Button>
      </div>
    </fieldset>
    <ErrorMessage error={error} />
  </Section>
}

export default function AiSettingsSection() {
  const { t } = usePreferences()
  const settings = useAgentUiStore(s => s.settings)
  const [loadError, setLoadError] = useState('')
  useEffect(() => {
    if (settings) return
    let current = true
    void window.api?.getSettings?.()?.then(result => {
      if (current && !useAgentUiStore.getState().settings) useAgentUiStore.setState({ settings: result })
    }).catch(reason => { if (current) setLoadError(String(reason)) })
    return () => { current = false }
  }, [settings])
  if (loadError && !settings) return <ErrorMessage error={loadError} />
  if (!settings) return <p role="status" className="py-4 text-xs text-text-muted">{t('正在读取设置…', 'Loading settings…')}</p>
  return <>
    <LocalServer settings={settings} />
    <AuthorizedFolders directories={settings.allowedDirectories} />
    <Transcription config={settings.transcription} />
    <Assistant assistant={settings.assistant} />
  </>
}
