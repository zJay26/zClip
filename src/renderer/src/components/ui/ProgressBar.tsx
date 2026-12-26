import React from 'react'
import { clamp, cx } from '../../lib/utils'

interface ProgressBarProps {
  value: number
  className?: string
}

const ProgressBar: React.FC<ProgressBarProps> = ({ value, className }) => {
  const percent = clamp(value, 0, 100)
  return (
    <div
      className={cx('h-1.5 w-full overflow-hidden rounded-full bg-panel-hover', className)}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
    >
      <div
        className="h-full rounded-full bg-accent-gradient transition-all duration-300 ease-out"
        style={{ width: `${percent}%` }}
      />
    </div>
  )
}

export default ProgressBar
