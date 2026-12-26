import React, { useEffect, useState } from 'react'
import { ArrowUpCircle, Bot, Clapperboard, Database, ExternalLink, Info, Keyboard, Monitor, Moon, Settings2, ShieldCheck, Sun } from 'lucide-react'
import { Button, Dialog, ToggleGroup } from '../ui'
import { usePreferences, type AppLanguage, type ThemePreference } from '../../contexts/preferences'
import { cx } from '../../lib/utils'
import { ShortcutList } from './ShortcutHelp'
import AiSettingsSection from '../Agent/AiSettingsSection'
import { proxyMode, refreshPlaybackProxies } from '../../lib/playback-proxy'
import type { ProxyMode } from '@shared/types'

export type SettingsPage = 'general' | 'ai' | 'shortcuts' | 'about'

interface SettingsDialogProps {
  open: boolean
  page: SettingsPage
  onPageChange: (page: SettingsPage) => void
  onClose: () => void
  cacheLabel: string
  onClearCache: () => void
  updateAvailable: boolean
  onOpenUpdates: () => void
  originRef?: React.RefObject<HTMLElement | null>
}

const REPOSITORY_URL = 'https://github.com/zJay26/zClip'

const Row: React.FC<{ title: string; hint?: string; children: React.ReactNode }> = ({ title, hint, children }) => (
  <div className="flex items-center justify-between gap-4 border-b border-border-subtle/70 py-3 last:border-b-0">
    <div className="min-w-0">
      <p className="text-xs font-medium text-text-primary">{title}</p>
      {hint && <p className="mt-0.5 text-[11px] leading-relaxed text-text-muted">{hint}</p>}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
)

const SettingsDialog: React.FC<SettingsDialogProps> = ({
  open, page, onPageChange, onClose, cacheLabel, onClearCache, updateAvailable, onOpenUpdates, originRef
}) => {
  const { t, themePreference, language, setTheme, setLanguage } = usePreferences()
  const [version, setVersion] = useState('')
  const [proxy, setProxy] = useState(proxyMode)

  useEffect(() => {
    if (!open || version || !window.api?.getUpdateState) return
    let active = true
    window.api.getUpdateState().then((state) => { if (active) setVersion(state.currentVersion) }).catch(() => {})
    return () => { active = false }
  }, [open, version])

  const pages: Array<{ id: SettingsPage; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: t('通用', 'General'), icon: <Settings2 aria-hidden size={15} strokeWidth={1.75} /> },
    { id: 'ai', label: t('AI 与 MCP', 'AI & MCP'), icon: <Bot aria-hidden size={15} strokeWidth={1.75} /> },
    { id: 'shortcuts', label: t('快捷键', 'Shortcuts'), icon: <Keyboard aria-hidden size={15} strokeWidth={1.75} /> },
    { id: 'about', label: t('关于', 'About'), icon: <Info aria-hidden size={15} strokeWidth={1.75} /> }
  ]

  return (
    <Dialog open={open} onClose={onClose} originRef={originRef} title={t('设置', 'Settings')} className="!w-[740px]">
      <div className="-mx-5 -mb-5 flex h-[min(540px,calc(100vh-8rem))] border-t border-border-subtle">
        <nav aria-label={t('设置分类', 'Settings sections')} className="w-40 shrink-0 space-y-0.5 border-r border-border-subtle p-2">
          {pages.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-current={page === item.id ? 'page' : undefined}
              onClick={() => onPageChange(item.id)}
              className={cx(
                'flex min-h-8 w-full items-center gap-2 rounded-sm px-2.5 text-left text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent',
                page === item.id ? 'bg-accent/15 text-accent-soft' : 'text-text-secondary hover:bg-panel-hover hover:text-text-primary'
              )}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>

        <div key={page} className="min-w-0 flex-1 overflow-y-auto px-5 py-2">
          {page === 'general' && (
            <>
              <Row title={t('主题', 'Theme')} hint={t('跟随系统会随 Windows 的深浅色设置自动切换。', 'System follows the Windows light or dark setting.')}>
                <ToggleGroup<ThemePreference>
                  label={t('主题', 'Theme')}
                  size="md"
                  className="w-64"
                  value={themePreference}
                  onChange={setTheme}
                  options={[
                    { value: 'light', label: t('浅色', 'Light'), icon: <Sun aria-hidden size={13} /> },
                    { value: 'dark', label: t('深色', 'Dark'), icon: <Moon aria-hidden size={13} /> },
                    { value: 'system', label: t('跟随系统', 'System'), icon: <Monitor aria-hidden size={13} /> }
                  ]}
                />
              </Row>
              <Row title={t('语言', 'Language')}>
                <ToggleGroup<AppLanguage>
                  label={t('语言', 'Language')}
                  size="md"
                  className="w-44"
                  value={language}
                  onChange={setLanguage}
                  options={[
                    { value: 'zh-CN', label: '中文' },
                    { value: 'en', label: 'English' }
                  ]}
                />
              </Row>
              <Row title={t('预览代理', 'Preview proxies')}
                hint={t('自动为高分辨率素材生成 720p 代理。导出始终使用原片。', 'Auto generates 720p previews for large sources. Exports use original files.')}>
                <select aria-label={t('预览代理', 'Preview proxies')} className="ui-input" value={proxy}
                  onChange={e => {
                    const next = e.target.value as ProxyMode
                    setProxy(next)
                    void refreshPlaybackProxies(next)
                  }}>
                  <option value="auto">{t('自动', 'Auto')}</option>
                  <option value="compatibility">{t('仅兼容性代理', 'Compatibility only')}</option>
                  <option value="720p">720p</option>
                  <option value="540p">540p</option>
                </select>
              </Row>
              <Row
                title={t('媒体缓存', 'Media cache')}
                hint={cacheLabel
                  ? t(`代理视频与时间线预览占用 ${cacheLabel}，清理不会删除原始素材。`, `Proxies and timeline previews use ${cacheLabel}. Clearing never deletes original media.`)
                  : t('当前没有缓存。清理不会删除原始素材。', 'The cache is empty. Clearing never deletes original media.')}
              >
                <Button onClick={onClearCache} disabled={!cacheLabel} leadingIcon={<Database aria-hidden size={14} strokeWidth={1.75} />}>
                  {t('清理缓存', 'Clear cache')}
                </Button>
              </Row>
              <Row
                title={t('软件更新', 'Software updates')}
                hint={updateAvailable
                  ? t('有新版本可用，由你决定何时下载与安装。', 'A new version is available. You decide when to download and install.')
                  : t('检查、下载与安装都由你手动确认。', 'Checking, downloading, and installing are always your choice.')}
              >
                <Button
                  onClick={onOpenUpdates}
                  variant={updateAvailable ? 'primary' : 'secondary'}
                  aria-label={t('软件更新', 'Software updates')}
                  leadingIcon={<ArrowUpCircle aria-hidden size={14} strokeWidth={1.75} />}
                >
                  {updateAvailable ? t('查看新版本', 'View update') : t('检查更新…', 'Check for updates…')}
                </Button>
              </Row>
            </>
          )}

          {page === 'ai' && <AiSettingsSection />}
          {page === 'shortcuts' && <div className="py-3"><ShortcutList /></div>}

          {page === 'about' && (
            <div className="flex h-full flex-col items-center justify-center pb-6 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-lg bg-accent-gradient text-white shadow-accent">
                <Clapperboard aria-hidden size={28} strokeWidth={1.6} />
              </span>
              <p className="mt-4 text-lg font-semibold tracking-[-0.02em] text-text-primary">zClip</p>
              <p className="mt-0.5 font-mono text-[11px] text-text-muted">{version ? `v${version}` : ' '}</p>
              <p className="mt-3 max-w-xs text-xs leading-relaxed text-text-secondary">
                {t('本地、离线、无订阅的视频剪辑器。', 'A local, offline video editor with no subscription.')}
              </p>
              <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-success/10 px-3 py-1 text-[11px] font-medium text-success">
                <ShieldCheck aria-hidden size={13} />
                {t('所有处理都在这台电脑上完成', 'Everything is processed on this computer')}
              </p>
              <a
                href={REPOSITORY_URL}
                target="_blank"
                rel="noreferrer"
                className="ui-btn mt-5 min-h-8 px-3 no-underline"
              >
                <ExternalLink aria-hidden size={14} strokeWidth={1.75} />
                {t('在 GitHub 查看 · MIT 开源', 'View on GitHub · MIT licensed')}
              </a>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  )
}

export default SettingsDialog
