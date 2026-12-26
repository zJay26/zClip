import type { MediaOperation, PrivacyParams } from './types'

/** All positions are source-relative, before fit, rotation, scaling and translation. */
export function activePrivacy(ops: readonly MediaOperation[] | undefined): PrivacyParams | undefined {
  return ops?.find(op => op.enabled && op.type === 'privacy')?.params as PrivacyParams | undefined
}

export function privacyRadius(strength: number): number {
  return Math.max(2, Math.round(strength * 0.8))
}

export function privacyRect(params: PrivacyParams, width: number, height: number) {
  const x = Math.floor(width * params.x / 100)
  const y = Math.floor(height * params.y / 100)
  return {
    x, y,
    width: Math.min(width, Math.ceil(width * (params.x + params.width) / 100)) - x,
    height: Math.min(height, Math.ceil(height * (params.y + params.height) / 100)) - y
  }
}
