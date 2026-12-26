import React, { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronDown } from 'lucide-react'
import { cx } from '../../lib/utils'
import Button from './Button'

export interface MenuItem {
  id: string
  label: React.ReactNode
  onSelect: () => void
  icon?: React.ReactNode
  shortcut?: string
  disabled?: boolean
  checked?: boolean
  dividerBefore?: boolean
  danger?: boolean
  /** Secondary line shown under the label, e.g. a file path. */
  hint?: React.ReactNode
}

interface MenuProps {
  label: React.ReactNode
  items: MenuItem[]
  leadingIcon?: React.ReactNode
  className?: string
  align?: 'start' | 'end'
  /** Accessible name when the visible label is not descriptive enough. */
  ariaLabel?: string
}

const Menu: React.FC<MenuProps> = ({ label, items, leadingIcon, className, align = 'start', ariaLabel }) => {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const keydown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', keydown)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', keydown)
    }
  }, [open])

  const focusRelative = (index: number, direction: 1 | -1): void => {
    let next = index
    for (let count = 0; count < items.length; count += 1) {
      next = (next + direction + items.length) % items.length
      if (!items[next]?.disabled) {
        itemRefs.current[next]?.focus()
        return
      }
    }
  }

  return (
    <div ref={rootRef} className={cx('relative', className)}>
      <Button
        ref={triggerRef}
        variant="ghost"
        leadingIcon={leadingIcon}
        trailingIcon={<ChevronDown aria-hidden size={13} strokeWidth={1.75} />}
        aria-haspopup="menu"
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setOpen(true)
            requestAnimationFrame(() => focusRelative(-1, 1))
          }
        }}
      >
        {label}
      </Button>
      <AnimatePresence>
        {open && (
          <motion.div
            role="menu"
            initial={{ opacity: 0, scale: 0.97, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: -2 }}
            transition={{ type: 'spring', bounce: 0, duration: 0.28 }}
            className={cx(
              'ui-material app-no-drag absolute top-[calc(100%+7px)] z-[80] max-h-[70vh] min-w-60 max-w-80 overflow-y-auto rounded-md p-1.5',
              align === 'end' ? 'right-0 origin-top-right' : 'left-0 origin-top-left'
            )}
          >
            {items.map((item, index) => (
              <React.Fragment key={item.id}>
                {item.dividerBefore && <div role="separator" className="mx-2 my-1 h-px bg-border-subtle" />}
                <button
                  ref={(element) => { itemRefs.current[index] = element }}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  className={cx(
                    'flex min-h-8 w-full items-center gap-2 rounded-xs px-2.5 py-1 text-left text-xs outline-none disabled:opacity-40',
                    item.danger
                      ? 'text-danger hover:bg-danger/10 focus-visible:bg-danger/10'
                      : 'text-text-secondary hover:bg-panel-hover hover:text-text-primary focus-visible:bg-panel-hover focus-visible:text-text-primary'
                  )}
                  onClick={() => {
                    item.onSelect()
                    setOpen(false)
                    triggerRef.current?.focus()
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault()
                      focusRelative(index, event.key === 'ArrowDown' ? 1 : -1)
                    }
                    if (event.key === 'Home' || event.key === 'End') {
                      event.preventDefault()
                      focusRelative(event.key === 'Home' ? -1 : 0, event.key === 'Home' ? 1 : -1)
                    }
                  }}
                >
                  <span className="flex w-4 shrink-0 items-center justify-center">
                    {item.checked ? <Check aria-hidden size={14} /> : item.icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.label}</span>
                    {item.hint && <span className="block truncate text-[10px] text-text-muted">{item.hint}</span>}
                  </span>
                  {item.shortcut && <span className="shrink-0 font-mono text-[10px] text-text-muted">{item.shortcut}</span>}
                </button>
              </React.Fragment>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export default Menu
