import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../../lib/utils'

export interface ContextMenuItem {
  id: string
  label: React.ReactNode
  onSelect: () => void
  icon?: React.ReactNode
  shortcut?: string
  disabled?: boolean
  danger?: boolean
  dividerBefore?: boolean
}

interface ContextMenuProps {
  /** Pointer position in client coordinates. */
  x: number
  y: number
  items: ContextMenuItem[]
  onClose: () => void
}

const MARGIN = 8

function place(x: number, y: number, width: number, height: number): { left: number; top: number } {
  const maxLeft = Math.max(MARGIN, window.innerWidth - width - MARGIN)
  const maxTop = Math.max(MARGIN, window.innerHeight - height - MARGIN)
  return {
    left: Math.min(Math.max(MARGIN, x), maxLeft),
    // Flip above the pointer when the menu would run off the bottom edge.
    top: y + height + MARGIN > window.innerHeight ? Math.max(MARGIN, Math.min(y - height, maxTop)) : y
  }
}

const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, items, onClose }) => {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(() => place(x, y, 220, 280))

  useLayoutEffect(() => {
    const rect = ref.current?.getBoundingClientRect()
    if (rect) setPosition(place(x, y, rect.width, rect.height))
  }, [x, y, items.length])

  useEffect(() => {
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return
      if (event instanceof PointerEvent && ref.current?.contains(event.target as Node)) return
      onClose()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    window.addEventListener('blur', onClose)
    const frame = requestAnimationFrame(() =>
      ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus()
    )
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  const focusRelative = (from: HTMLElement, direction: 1 | -1): void => {
    const buttons = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])
    const index = buttons.indexOf(from as HTMLButtonElement)
    buttons[(index + direction + buttons.length) % buttons.length]?.focus()
  }

  return createPortal(
    <div
      ref={ref}
      role="menu"
      className="ui-material fixed z-[85] max-h-[min(80vh,360px)] min-w-[208px] overflow-y-auto rounded-md p-1.5"
      style={position}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => (
        <React.Fragment key={item.id}>
          {item.dividerBefore && <div role="separator" className="mx-2 my-1 h-px bg-border-subtle" />}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            className={cx(
              'flex min-h-8 w-full items-center gap-2 rounded-xs px-2.5 text-left text-xs outline-none disabled:opacity-40',
              item.danger
                ? 'text-danger hover:bg-danger/10 focus-visible:bg-danger/10'
                : 'text-text-secondary hover:bg-panel-hover hover:text-text-primary focus-visible:bg-panel-hover focus-visible:text-text-primary'
            )}
            onClick={() => {
              item.onSelect()
              onClose()
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                focusRelative(event.currentTarget, event.key === 'ArrowDown' ? 1 : -1)
              }
            }}
          >
            <span className="flex w-4 shrink-0 items-center justify-center">{item.icon}</span>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.shortcut && <span className="shrink-0 font-mono text-[10px] text-text-muted">{item.shortcut}</span>}
          </button>
        </React.Fragment>
      ))}
    </div>,
    document.body
  )
}

export default ContextMenu
