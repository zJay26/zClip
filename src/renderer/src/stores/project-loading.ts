import { cropFits } from '@shared/crop'
import type { CropParams, MediaInfo, ProjectData } from '../../../shared/types'
import { translate as t } from '../contexts/preferences'
import { preparePlayback } from '../lib/playback-proxy'
import { commitProjectDrafts } from './project-drafts'
import type { ProjectStore } from './project-store-types'

export async function mapWithConcurrency<T, R>(items: T[], concurrency: number, mapper: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      results[index] = await mapper(items[index])
    }
  })
  await Promise.all(workers)
  return results
}

export function applyPlaybackResult(
  info: MediaInfo,
  fallbackPath: string,
  playback: { success: boolean; playbackPath?: string; playbackIsProxy?: boolean }
): MediaInfo {
  return {
    ...info,
    playbackPath: playback.success && playback.playbackPath ? playback.playbackPath : fallbackPath,
    playbackIsProxy: Boolean(playback.success && playback.playbackIsProxy),
    playbackProxyFailed: !playback.success
  }
}


type SetPatch = (patch: Partial<ProjectStore> | ((s: ProjectStore) => Partial<ProjectStore>)) => void

/** All results (including preview preparation) belong to exactly one document.
 * Never apply a probe result to a newer edit or an in-progress replacement. */
export function createProjectLoader(get: () => ProjectStore, set: SetPatch) {
  let active: AbortController | undefined

  function cancel() {
    if (!active) return
    active.abort()
    active = undefined
    set({ loading: false, loadingProject: false })
  }

  async function load(path: string | null, recovery?: ProjectData): Promise<boolean> {
    if (!commitProjectDrafts()) return false
    const initial = get()
    if (initial.merging || initial.exporting || (initial.loading && !active)) {
      initial.showToast(t('请等待当前任务完成', 'Wait for the current job to finish'), 'info')
      return false
    }
    if (initial.projectDirty && !window.confirm(t('当前项目有未保存的更改，确定要放弃并打开其他项目吗？',
      'The current project has unsaved changes. Discard them and open another project?'))) return false
    active?.abort()
    const request = active = new AbortController()
    const current = () => !request.signal.aborted && get().documentId === initial.documentId
    set({ loading: true, loadingProject: true, playing: false })
    try {
      let data = recovery
      if (path) {
        const result = await window.api.openProjectFile(path)
        if (!current()) return false
        if (!result.success || !result.data) throw new Error(result.error || t('无法读取项目文件', 'Could not read project file'))
        data = result.data
      }
      if (!data) return false
      const paths = [...new Set(data.clips.map(c => c.filePath))]
      const required = new Map<string, number>()
      for (const c of data.clips) required.set(c.filePath, Math.max(required.get(c.filePath) ?? 0, c.trimBoundEnd ?? c.duration))
      const refreshed = new Map<string, MediaInfo>()
      const missing: string[] = []
      await mapWithConcurrency(paths, 3, async file => {
        if (!current()) return
        const result = await window.api.getMediaInfo(file)
        if (result.success && result.data && result.data.duration + 0.001 >= required.get(file)!) refreshed.set(file, result.data)
        else missing.push(file)
      })
      if (!current() || !commitProjectDrafts()) return false
      if (initial.documentRevision !== get().documentRevision || get().exporting || get().merging) {
        get().showToast(t('加载期间项目有变化，已保留当前编辑', 'Project changed during loading. Kept the current edits.'), 'info')
        return false
      }
      for (const clip of data.clips) {
        const info = refreshed.get(clip.filePath)
        const crop = data.operationsByClip[clip.id]?.find(op => op.type === 'crop')
        if (info && crop && !cropFits(crop.params as CropParams, info)) {
          refreshed.delete(clip.filePath)
          missing.push(clip.filePath)
        }
      }
      const clips = data.clips.map(c => ({ ...c, mediaInfo: refreshed.get(c.filePath) ?? c.mediaInfo }))
      active = undefined
      get().restoreProjectData({ ...data, clips }, path)
      const documentId = get().documentId
      set({ missingMediaPaths: missing, ...(recovery && { projectDirty: true, documentRevision: 1, autosaveReady: true }) })
      if (!recovery && (initial.projectDirty || initial.autosaveReady)) {
        void get().clearAutosave().catch(() => {
          if (get().documentId === documentId) get().showToast(t('无法清理旧自动保存', 'Could not clear the previous autosave'), 'error')
        })
      }
      if (path) void get().refreshRecentProjects()
      void mapWithConcurrency([...refreshed.keys()], 2, async file => {
        if (get().documentId !== documentId) return
        const playback = await preparePlayback(file).catch(() => ({ success: false }))
        if (get().documentId !== documentId) return
        set(state => ({
          clips: state.clips.map(c => c.filePath === file
            ? { ...c, mediaInfo: applyPlaybackResult(c.mediaInfo, file, playback) } : c),
          mediaInfo: state.mediaInfo?.filePath === file ? applyPlaybackResult(state.mediaInfo, file, playback) : state.mediaInfo,
          projectDirty: state.projectDirty
        }))
      }).catch(() => {})
      if (missing.length) {
        get().showToast(t('项目已打开，但有 ' + missing.length + ' 个素材无法访问，请重新定位素材',
          'Project opened, but ' + missing.length + ' media file(s) are unavailable. Relink them to continue.'), 'error')
      } else {
        get().showToast(recovery ? t('已恢复自动保存项目', 'Autosaved project restored') : t('项目已打开', 'Project opened'), 'success')
      }
      return true
    } catch (error) {
      if (current()) get().showToast(t('项目打开失败', 'Could not open project') + ' · ' + String(error), 'error')
      return false
    } finally {
      if (active === request) {
        active = undefined
        if (current()) set({ loading: false, loadingProject: false })
      }
    }
  }

  return { load, cancel }
}
