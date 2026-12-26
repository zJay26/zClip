import React from 'react'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { motion } from 'motion/react'
import IconButton from './IconButton'
import { usePreferences } from '../../contexts/preferences'

type ToastTone = 'default' | 'success' | 'danger'

interface ToastProps {
  children: React.ReactNode
  tone?: ToastTone
  onClose?: () => void
  action?: { label: string; onSelect: () => void }
}

const icons = {
  default: <Info aria-hidden size={16} strokeWidth={1.75} className="shrink-0 text-accent-soft" />,
  success: <CheckCircle2 aria-hidden size={16} strokeWidth={1.75} className="shrink-0 text-success" />,
  danger: <AlertCircle aria-hidden size={16} strokeWidth={1.75} className="shrink-0 text-danger" />
}

const Toast: React.FC<ToastProps> = ({ children, tone = 'default', onClose, action }) => {
  const { t } = usePreferences()
  return (
    <motion.div
      role={tone === 'danger' ? 'alert' : 'status'}
      aria-live={tone === 'danger' ? 'assertive' : 'polite'}
      initial={{ opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 6, scale: 0.98 }}
      transition={{ type: 'spring', bounce: 0, duration: 0.32 }}
      className="ui-material flex min-h-11 max-w-[min(560px,calc(100vw-32px))] items-center gap-2.5 rounded-md py-2 pl-3.5 pr-2 text-xs font-medium text-text-primary"
    >
      {icons[tone]}
      <span className="min-w-0 flex-1 break-words">{children}</span>
      {action && (
        <button
          type="button"
          className="shrink-0 rounded-xs px-2 py-1 text-xs font-semibold text-accent-soft outline-none hover:bg-accent/15 focus-visible:ring-2 focus-visible:ring-accent"
          onClick={action.onSelect}
        >
          {action.label}
        </button>
      )}
      {onClose && <IconButton label={t('关闭通知', 'Close notification')} icon={<X aria-hidden size={14} />} size="sm" onClick={onClose} />}
    </motion.div>
  )
}

export default Toast
