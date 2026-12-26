// ============================================================
// UI store — 仅影响编辑体验、不属于项目文档的界面偏好
// （吸附、循环播放、预览音量、参考线），持久化到 localStorage
// ============================================================

import { create } from 'zustand'
import { clamp } from '../lib/utils'

interface UiPreferences {
  snapEnabled: boolean
  loop: boolean
  /** Preview-only master volume, 0–1. Never applied to exports. */
  previewVolume: number
  muted: boolean
  showGuides: boolean
}

interface UiState extends UiPreferences {
  toggleSnap: () => void
  toggleLoop: () => void
  toggleMuted: () => void
  toggleGuides: () => void
  setPreviewVolume: (volume: number) => void
}

const STORAGE_KEY = 'zclip.ui.editor.v1'
const DEFAULTS: UiPreferences = {
  snapEnabled: true,
  loop: false,
  previewVolume: 1,
  muted: false,
  showGuides: false
}

function read(): UiPreferences {
  if (typeof window === 'undefined') return DEFAULTS
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}') as Partial<UiPreferences>
    return {
      snapEnabled: typeof value.snapEnabled === 'boolean' ? value.snapEnabled : DEFAULTS.snapEnabled,
      loop: typeof value.loop === 'boolean' ? value.loop : DEFAULTS.loop,
      previewVolume: typeof value.previewVolume === 'number' && Number.isFinite(value.previewVolume)
        ? clamp(value.previewVolume, 0, 1)
        : DEFAULTS.previewVolume,
      muted: typeof value.muted === 'boolean' ? value.muted : DEFAULTS.muted,
      showGuides: typeof value.showGuides === 'boolean' ? value.showGuides : DEFAULTS.showGuides
    }
  } catch {
    return DEFAULTS
  }
}

export const useUiStore = create<UiState>((set) => ({
  ...read(),
  toggleSnap: () => set((state) => ({ snapEnabled: !state.snapEnabled })),
  toggleLoop: () => set((state) => ({ loop: !state.loop })),
  toggleMuted: () => set((state) => ({ muted: !state.muted })),
  toggleGuides: () => set((state) => ({ showGuides: !state.showGuides })),
  setPreviewVolume: (volume) => set({ previewVolume: clamp(volume, 0, 1), muted: false })
}))

useUiStore.subscribe((state) => {
  try {
    const { snapEnabled, loop, previewVolume, muted, showGuides } = state
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ snapEnabled, loop, previewVolume, muted, showGuides }))
  } catch {
    // Persistence is best-effort; the toggles still work for this session.
  }
})

/** Effective preview gain after mute. */
export function getPreviewGain(state: Pick<UiPreferences, 'previewVolume' | 'muted'>): number {
  return state.muted ? 0 : state.previewVolume
}
