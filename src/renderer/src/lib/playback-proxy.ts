import { useProjectStore } from '../stores/project-store'
import { translate as t } from '../contexts/preferences'
import type { ProxyMode } from '@shared/types'

const key = 'zclip.proxy-mode.v1'
export function proxyMode(): ProxyMode {
  try {
    const mode = window.localStorage.getItem(key)
    if (mode === '540p' || mode === '720p' || mode === 'compatibility') return mode
  } catch { /* preferences are optional */ }
  return 'auto'
}

let generation = 0
let preference: ProxyMode | undefined

export async function preparePlayback(file: string): ReturnType<typeof window.api.preparePlayback> {
  for (;;) {
    const previous = generation
    const result = await window.api.preparePlayback(file, preference ?? proxyMode())
    if (previous === generation) return result
  }
}

export async function refreshPlaybackProxies(mode?: ProxyMode): Promise<void> {
  if (mode) {
    preference = mode
    try { window.localStorage.setItem(key, mode) } catch { /* keep the session setting */ }
  }
  const request = ++generation
  const { clips, documentId, selectedClipId, showToast } = useProjectStore.getState()
  const selected = clips.find(c => c.id === selectedClipId)
  const files = Array.from(new Set([...(selected ? [selected.filePath] : []), ...clips.map(c => c.filePath)]))
  const valid = () => generation === request && documentId === useProjectStore.getState().documentId
  let cursor = 0
  let failed = 0
  async function worker() {
    while (cursor < files.length && valid()) {
      const file = files[cursor++]
      const result = await preparePlayback(file).catch(() => ({ success: false, playbackPath: undefined, playbackIsProxy: false }))
      if (!valid()) return
      if (!result.success) failed++
      useProjectStore.setState(s => {
        const updated = s.clips.map(c => c.filePath !== file ? c : { ...c, mediaInfo: {
          ...c.mediaInfo, playbackPath: result.playbackPath ?? file, playbackIsProxy: !!result.playbackIsProxy,
          playbackProxyFailed: !result.success
        } })
        return { clips: updated, mediaInfo: updated.find(c => c.id === s.selectedClipId)?.mediaInfo ?? s.mediaInfo }
      })
    }
  }
  if (!files.length) return
  await Promise.all([worker(), worker()])
  if (valid() && failed) showToast(t(`${failed} 个素材无法生成代理`, `Could not prepare ${failed} proxies`), 'error')
}
