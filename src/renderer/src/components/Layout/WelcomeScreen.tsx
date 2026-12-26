import React from 'react'
import { Clapperboard, Clock, Download, FolderOpen, MousePointerClick, Scissors, Upload, X } from 'lucide-react'
import { Button } from '../ui'
import { usePreferences, type AppLanguage } from '../../contexts/preferences'
import type { RecentProject } from '../../../../shared/types'

interface WelcomeScreenProps {
  loading: boolean
  recentProjects: RecentProject[]
  onOpenFiles: () => void
  onOpenProject: () => void
  onOpenRecentProject: (filePath: string) => void
  onRemoveRecentProject: (filePath: string) => void
}

const RELATIVE_STEPS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60]
]

export function formatRelativeTime(iso: string, language: AppLanguage, now = Date.now()): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return ''
  const seconds = Math.round((time - now) / 1000)
  const formatter = new Intl.RelativeTimeFormat(language === 'en' ? 'en' : 'zh-CN', { numeric: 'auto' })
  for (const [unit, size] of RELATIVE_STEPS) {
    if (Math.abs(seconds) >= size) return formatter.format(Math.round(seconds / size), unit)
  }
  return language === 'en' ? 'just now' : '刚刚'
}

const WelcomeScreen: React.FC<WelcomeScreenProps> = ({
  loading, recentProjects, onOpenFiles, onOpenProject, onOpenRecentProject, onRemoveRecentProject
}) => {
  const { t, language } = usePreferences()
  const steps = [
    { icon: <MousePointerClick aria-hidden size={15} strokeWidth={1.75} />, title: t('拖进来', 'Drop it in'), text: t('把视频、音频或图片拖到窗口任意位置。', 'Drag videos, audio or images anywhere onto the window.') },
    { icon: <Scissors aria-hidden size={15} strokeWidth={1.75} />, title: t('剪一刀', 'Make the cut'), text: t('按 C 分割，拖动边缘裁剪，Delete 删除。', 'Press C to split, drag edges to trim, Delete to remove.') },
    { icon: <Download aria-hidden size={15} strokeWidth={1.75} />, title: t('导出', 'Export'), text: t('Ctrl+E 导出为 MP4、GIF、MP3 等 11 种格式。', 'Ctrl+E exports to MP4, GIF, MP3, and 8 more formats.') }
  ]

  return (
    <div className="ui-card relative flex min-h-0 flex-1 items-center justify-center overflow-y-auto">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            'radial-gradient(60% 55% at 28% 30%, rgb(var(--accent-from) / 0.13), transparent 70%), radial-gradient(45% 45% at 78% 72%, rgb(var(--accent-to) / 0.1), transparent 70%)'
        }}
      />
      <div className="relative grid w-full max-w-[880px] gap-8 px-8 py-10 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-center lg:gap-12">
        <section>
          <span className="flex h-12 w-12 items-center justify-center rounded-md bg-accent-gradient text-white shadow-accent">
            <Clapperboard aria-hidden size={24} strokeWidth={1.6} />
          </span>
          <h1 className="mt-5 text-[26px] font-semibold leading-tight tracking-[-0.03em] text-text-primary">
            {t('把第一段素材', 'Put your first clip')}
            <br />
            <span className="text-accent-gradient">{t('放上时间线', 'on the timeline')}</span>
          </h1>
          <p className="mt-3 max-w-sm text-sm leading-relaxed text-text-secondary">
            {t('选择视频、音频或图片，或直接从资源管理器拖入。剪辑和导出在本机完成。', 'Choose videos, audio or images, or drop them here from File Explorer. Edit and export locally.')}
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-2.5">
            <Button size="lg" variant="primary" disabled={loading} leadingIcon={<Upload aria-hidden size={17} strokeWidth={1.75} />} onClick={onOpenFiles}>
              {t('导入媒体', 'Import media')}
            </Button>
            <Button size="lg" disabled={loading} leadingIcon={<FolderOpen aria-hidden size={17} strokeWidth={1.75} />} onClick={onOpenProject}>
              {t('打开项目', 'Open project')}
            </Button>
          </div>
          <p className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-text-muted">
            <span className="inline-flex items-center gap-1.5"><kbd className="ui-kbd">Ctrl+I</kbd>{t('导入', 'Import')}</span>
            <span className="inline-flex items-center gap-1.5"><kbd className="ui-kbd">Ctrl+O</kbd>{t('打开项目', 'Open project')}</span>
            <span className="inline-flex items-center gap-1.5"><kbd className="ui-kbd">F1</kbd>{t('全部快捷键', 'All shortcuts')}</span>
          </p>
        </section>

        <section aria-label={recentProjects.length > 0 ? t('最近项目', 'Recent projects') : t('三步上手', 'Three steps')} className="rounded-lg border border-border-subtle bg-panel-muted/45 p-2">
          {recentProjects.length > 0 ? (
            <>
              <h2 className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                <Clock aria-hidden size={12} strokeWidth={2} />
                {t('最近项目', 'Recent projects')}
              </h2>
              <ul className="max-h-[300px] space-y-0.5 overflow-y-auto">
                {recentProjects.map((project) => (
                  <li key={project.filePath} className="group relative">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => onOpenRecentProject(project.filePath)}
                      className="flex w-full items-center gap-3 rounded-sm px-2.5 py-2 pr-9 text-left outline-none transition-colors hover:bg-panel-hover focus-visible:bg-panel-hover focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xs bg-accent/15 text-accent-soft">
                        <Clapperboard aria-hidden size={15} strokeWidth={1.75} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-text-primary">{project.name}</span>
                        <span className="block truncate text-[10px] text-text-muted" title={project.filePath}>{project.filePath}</span>
                      </span>
                      <span className="shrink-0 text-[10px] text-text-muted group-hover:opacity-0 group-focus-within:opacity-0">{formatRelativeTime(project.updatedAt, language)}</span>
                    </button>
                    <button
                      type="button"
                      aria-label={t(`从最近项目中移除 ${project.name}`, `Remove ${project.name} from recent projects`)}
                      title={t('从列表移除（不删除文件）', 'Remove from list (the file is kept)')}
                      onClick={() => onRemoveRecentProject(project.filePath)}
                      className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-xs text-text-muted opacity-0 outline-none transition-opacity hover:bg-panel hover:text-text-primary focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent group-hover:opacity-100 group-focus-within:opacity-100"
                    >
                      <X aria-hidden size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <ol className="space-y-0.5">
              {steps.map((step, index) => (
                <li key={step.title} className="flex items-start gap-3 px-2.5 py-2.5">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xs bg-accent/15 text-accent-soft">{step.icon}</span>
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-text-primary">{index + 1}. {step.title}</span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-text-muted">{step.text}</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  )
}

export default WelcomeScreen
