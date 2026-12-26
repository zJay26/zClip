import React from 'react'
import { Clapperboard, Download, FilePlus, FilePlus2, FolderOpen, Link2, Redo2, Save, SaveAll, Settings, Undo2 } from 'lucide-react'
import { usePreferences } from '../../contexts/preferences'
import { useAgentUiStore } from '../../stores/agent-ui-store'
import { Button, IconButton, Menu, type MenuItem } from '../ui'
import type { RecentProject, TimelineClip } from '../../../../shared/types'

interface TopToolbarProps {
  loading: boolean
  sourceFile: string | null
  hasSubtitles?: boolean
  clips: TimelineClip[]
  projectFilePath: string | null
  projectDirty: boolean
  recentProjects: RecentProject[]
  canUndo: boolean
  canRedo: boolean
  onUndo: () => void
  onRedo: () => void
  onOpenFiles: () => void
  onNewProject: () => void
  onOpenProject: () => void
  onSaveProject: () => void
  onSaveProjectAs: () => void
  onOpenRecentProject: (filePath: string) => void
  onOpenExport: () => void
  onOpenSettings: () => void
  updateAvailable: boolean
  missingMediaCount: number
  onRelinkMissingMedia: () => void
  exportButtonRef?: React.RefObject<HTMLButtonElement>
  settingsButtonRef?: React.RefObject<HTMLButtonElement>
}

const iconProps = { size: 15, strokeWidth: 1.75 } as const

function AgentStatusPill() {
  const { t } = usePreferences()
  const status = useAgentUiStore(s => s.mcpStatus)
  const action = useAgentUiStore(s => s.activeAction)
  const hasEntries = useAgentUiStore(s => s.entries.length > 0)
  if (!status?.enabled && !status?.running && !action && !hasEntries) return null

  let dot = 'bg-text-muted'
  let label = t('AI 活动', 'AI activity')
  if (action) {
    dot = 'bg-accent motion-safe:animate-pulse'
    label = 'AI · ' + action.tool
  } else if (status?.lastError) {
    dot = 'bg-danger'
    label = 'MCP!'
  } else if (status?.running) {
    dot = status.readOnlyMode ? 'bg-warning' : 'bg-success'
    label = status.readOnlyMode ? t('MCP 只读', 'MCP RO') : 'MCP'
  }
  return <Button size="sm" variant="ghost" className="max-w-36 rounded-full" aria-haspopup="dialog"
    title={t('查看 AI 活动', 'View AI activity')} onClick={() => useAgentUiStore.setState({ drawerOpen: true })}
    leadingIcon={<span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />}>{label}</Button>
}

// The native caption buttons are overlaid on the right edge of the title bar;
// reserve their width so our own controls never sit underneath them.
const CAPTION_BUTTON_INSET = 'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, calc(100vw - 138px)) + 8px)'

const TopToolbar: React.FC<TopToolbarProps> = ({
  loading, sourceFile, hasSubtitles, clips, projectFilePath, projectDirty, recentProjects,
  canUndo, canRedo, onUndo, onRedo, onOpenFiles, onNewProject, onOpenProject, onSaveProject,
  onSaveProjectAs, onOpenRecentProject, onOpenExport, onOpenSettings, updateAvailable,
  missingMediaCount, onRelinkMissingMedia, exportButtonRef, settingsButtonRef
}) => {
  const { t } = usePreferences()
  const fileName = sourceFile ? sourceFile.split(/[\\/]/).pop() : null
  const projectName = projectFilePath
    ? projectFilePath.split(/[\\/]/).pop()?.replace(/\.zclip$/i, '') || t('未命名项目', 'Untitled project')
    : t('未命名项目', 'Untitled project')
  const projectItems: MenuItem[] = [
    { id: 'new', label: t('新建项目', 'New project'), icon: <FilePlus aria-hidden {...iconProps} />, shortcut: 'Ctrl+N', onSelect: onNewProject },
    { id: 'open', label: t('打开项目…', 'Open project…'), icon: <FolderOpen aria-hidden {...iconProps} />, shortcut: 'Ctrl+O', onSelect: onOpenProject },
    { id: 'import', label: t('导入媒体…', 'Import media…'), icon: <FilePlus2 aria-hidden {...iconProps} />, shortcut: 'Ctrl+I', disabled: loading, dividerBefore: true, onSelect: onOpenFiles },
    { id: 'save', label: t('保存项目', 'Save project'), icon: <Save aria-hidden {...iconProps} />, shortcut: 'Ctrl+S', disabled: loading, dividerBefore: true, onSelect: onSaveProject },
    { id: 'save-as', label: t('项目另存为…', 'Save project as…'), icon: <SaveAll aria-hidden {...iconProps} />, shortcut: 'Ctrl+Shift+S', disabled: loading, onSelect: onSaveProjectAs },
    ...recentProjects.map((project, index) => ({
      id: `recent-${project.filePath}`,
      label: project.name,
      hint: project.filePath,
      dividerBefore: index === 0,
      icon: <Clapperboard aria-hidden {...iconProps} />,
      onSelect: () => onOpenRecentProject(project.filePath)
    }))
  ]

  return (
    <header
      className="app-drag relative z-40 flex shrink-0 items-center gap-2 pl-3"
      style={{ height: 'var(--titlebar-height)', paddingRight: CAPTION_BUTTON_INSET }}
    >
      <div className="app-no-drag flex min-w-0 items-center gap-1.5">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm bg-accent-gradient text-white shadow-accent">
          <Clapperboard aria-hidden size={16} strokeWidth={1.75} />
        </span>
        <Menu label={<span className="font-semibold text-text-primary">{projectName}</span>} items={projectItems} className="min-w-0 max-w-[240px]" />
        {projectDirty && <span className="-ml-1 h-1.5 w-1.5 shrink-0 rounded-full bg-warning" title={t('项目有未保存的更改', 'Project has unsaved changes')} />}
      </div>
      <div className="ui-divider mx-0.5" />
      <div className="app-no-drag flex items-center gap-0.5">
        <IconButton label={t('撤销 (Ctrl+Z)', 'Undo (Ctrl+Z)')} icon={<Undo2 aria-hidden {...iconProps} />} disabled={!canUndo} onClick={onUndo} tooltipSide="bottom" />
        <IconButton label={t('重做 (Ctrl+Y)', 'Redo (Ctrl+Y)')} icon={<Redo2 aria-hidden {...iconProps} />} disabled={!canRedo} onClick={onRedo} tooltipSide="bottom" />
        <IconButton label={t('保存项目 (Ctrl+S)', 'Save project (Ctrl+S)')} icon={<Save aria-hidden {...iconProps} />} disabled={loading} onClick={onSaveProject} tooltipSide="bottom" />
      </div>

      {/* The centre stays a drag region and only describes what is open. */}
      <div className="flex min-w-0 flex-1 items-center justify-center gap-2 px-3 text-xs text-text-muted">
        {fileName && (
          <>
            <span className="truncate font-medium text-text-secondary">{fileName}</span>
            {clips.length > 1 && <span className="shrink-0">· {t(`${clips.length} 个片段`, `${clips.length} clips`)}</span>}
          </>
        )}
      </div>

      <div className="app-no-drag flex shrink-0 items-center gap-1.5">
        <AgentStatusPill />
        {missingMediaCount > 0 && (
          <Button
            onClick={onRelinkMissingMedia}
            variant="danger"
            leadingIcon={<Link2 aria-hidden {...iconProps} />}
            title={t('为项目中无法访问的素材选择替代文件', 'Choose replacement files for unavailable media')}
          >
            {t(`重新定位 ${missingMediaCount}`, `Relink ${missingMediaCount}`)}
          </Button>
        )}
        <Button onClick={onOpenFiles} disabled={loading} leadingIcon={<FilePlus2 aria-hidden {...iconProps} />}>{t('导入媒体', 'Import media')}</Button>
        <span className="relative">
          <IconButton ref={settingsButtonRef} label={t('设置', 'Settings')} icon={<Settings aria-hidden {...iconProps} />} onClick={onOpenSettings} tooltipSide="bottom" />
          {updateAvailable && <span className="pointer-events-none absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" />}
        </span>
        <Button ref={exportButtonRef} onClick={onOpenExport} disabled={(!clips.length && !hasSubtitles) || loading} variant="primary" className="px-3.5" leadingIcon={<Download aria-hidden {...iconProps} />}>{t('导出', 'Export')}</Button>
      </div>
    </header>
  )
}

export default TopToolbar
