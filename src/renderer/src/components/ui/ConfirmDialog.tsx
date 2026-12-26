import React, { useRef } from 'react'
import Button from './Button'
import Dialog from './Dialog'
import { usePreferences } from '../../contexts/preferences'

export interface ConfirmRequest {
  title: string
  description: string
  confirmLabel: string
  danger?: boolean
  onConfirm: () => void
}

interface ConfirmDialogProps {
  request: ConfirmRequest | null
  onClose: () => void
}

/** In-app replacement for window.confirm so prompts match the rest of the UI. */
const ConfirmDialog: React.FC<ConfirmDialogProps> = ({ request, onClose }) => {
  const { t } = usePreferences()
  // Keep the last request around so the text does not vanish during the exit animation.
  const lastRef = useRef(request)
  if (request) lastRef.current = request
  const shown = request ?? lastRef.current
  return (
    <Dialog open={request !== null} title={shown?.title ?? ''} description={shown?.description} onClose={onClose} className="w-[420px]">
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>{t('取消', 'Cancel')}</Button>
        <Button
          variant={shown?.danger ? 'danger' : 'primary'}
          onClick={() => {
            request?.onConfirm()
            onClose()
          }}
        >
          {shown?.confirmLabel}
        </Button>
      </div>
    </Dialog>
  )
}

export default ConfirmDialog
