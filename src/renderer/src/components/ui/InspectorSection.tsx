import React from 'react'
import { ChevronDown } from 'lucide-react'
import { cx } from '../../lib/utils'

interface InspectorSectionProps {
  title: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
  meta?: React.ReactNode
  icon?: React.ReactNode
  className?: string
  /** When set, the collapsed state is remembered across sessions. */
  storageKey?: string
}

const STORAGE_PREFIX = 'zclip.ui.inspector-section.'

function readOpen(storageKey: string | undefined, fallback: boolean): boolean {
  if (!storageKey) return fallback
  try {
    const value = window.localStorage.getItem(STORAGE_PREFIX + storageKey)
    return value === null ? fallback : value === '1'
  } catch {
    return fallback
  }
}

const InspectorSection: React.FC<InspectorSectionProps> = ({ title, children, defaultOpen = true, meta, icon, className, storageKey }) => (
  <details
    open={readOpen(storageKey, defaultOpen) || undefined}
    className={cx('group border-b border-border-subtle last:border-b-0', className)}
    onToggle={(event) => {
      if (!storageKey) return
      try {
        window.localStorage.setItem(STORAGE_PREFIX + storageKey, event.currentTarget.open ? '1' : '0')
      } catch {
        // Remembering the collapsed state is best-effort.
      }
    }}
  >
    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-2 text-xs font-semibold text-text-primary outline-none transition-colors hover:bg-panel-hover/40 focus-visible:bg-panel-hover/40">
      <span className="flex items-center gap-2">
        {icon && <span className="flex h-5 w-5 items-center justify-center text-text-muted">{icon}</span>}
        {title}
      </span>
      <span className="flex items-center gap-2 text-text-secondary">
        {meta}
        <ChevronDown aria-hidden size={15} strokeWidth={1.75} className="collapse-chevron text-text-muted" />
      </span>
    </summary>
    <div className="px-4 pb-4 pt-1">{children}</div>
  </details>
)

export default InspectorSection
