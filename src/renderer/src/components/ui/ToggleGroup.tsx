import React, { useId } from 'react'
import { motion } from 'motion/react'
import { cx } from '../../lib/utils'

export interface ToggleOption<T extends string | number> {
  value: T
  label: React.ReactNode
  icon?: React.ReactNode
  /** Accessible name / tooltip when the visible label is an icon or abbreviation. */
  title?: string
  disabled?: boolean
}

interface ToggleGroupProps<T extends string | number> {
  /** Currently selected value; null when nothing matches (e.g. a custom number). */
  value: T | null
  options: ToggleOption<T>[]
  onChange: (value: T) => void
  label: string
  size?: 'sm' | 'md'
  className?: string
}

/** Mutually exclusive choice rendered as one pill track with a sliding highlight. */
function ToggleGroup<T extends string | number>({
  value, options, onChange, label, size = 'sm', className
}: ToggleGroupProps<T>): React.ReactElement {
  const id = useId()
  return (
    <div
      role="group"
      aria-label={label}
      className={cx('grid gap-0.5 rounded-sm bg-panel-muted p-0.5', className)}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            key={String(option.value)}
            type="button"
            aria-pressed={selected}
            aria-label={option.title}
            title={option.title}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cx(
              'relative flex items-center justify-center gap-1 rounded-xs px-1.5 font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40',
              size === 'sm' ? 'min-h-7 text-[11px]' : 'min-h-8 text-xs',
              selected ? 'text-text-primary' : 'text-text-muted hover:text-text-primary'
            )}
          >
            {selected && (
              <motion.span
                layoutId={`${id}-active`}
                className="absolute inset-0 rounded-xs bg-panel shadow-[0_1px_3px_rgb(0_0_0/0.22),0_0_0_1px_var(--hairline)]"
                transition={{ type: 'spring', bounce: 0, duration: 0.28 }}
              />
            )}
            <span className="relative z-10 inline-flex min-w-0 items-center gap-1 truncate">
              {option.icon}
              {option.label}
            </span>
          </button>
        )
      })}
    </div>
  )
}

export default ToggleGroup
