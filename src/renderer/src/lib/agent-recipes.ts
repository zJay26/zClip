import type { AgentActionLogEntry, AgentClipSummary, AgentCommandResult, TimelineMappedInterval } from '@shared/agent-types'
import { serializeSrt } from '@shared/subtitle-utils'
import { mapTranscriptSegmentsToTimeline } from '@shared/transcript-timing'
import { translate as t } from '../contexts/preferences'
import { executeAgentCommand, executeEditSequence, summarizeClip } from '../stores/agent-commands'
import { useAgentUiStore } from '../stores/agent-ui-store'
import { useProjectStore } from '../stores/project-store'
import { commitProjectDrafts } from '../stores/project-drafts'
import { getLinkedAudioClipId } from '../stores/project-store-helpers'
import type { ProjectStore } from '../stores/project-store-types'

export const recipes = [
  { id: 'remove-silences', title: ['剪掉选中片段静音并收紧空隙', 'Remove silences & close gaps'],
    description: ['检测至少 0.45 秒的静音，保留语音边缘。', 'Cut pauses of at least 0.45 seconds with padding around speech.'] },
  { id: 'split-scenes', title: ['按画面切换自动切分片段', 'Split clip at scene cuts'],
    description: ['检测画面切换，在剪辑点分割视频。', 'Detect scene changes and split the video at each cut.'] },
  { id: 'normalize-loudness', title: ['音量响度标准化 (-14 LUFS)', 'Normalize loudness (-14 LUFS)'],
    description: ['测量片段响度并调整音量。', 'Measure clip loudness and apply the recommended gain.'] },
  { id: 'remove-gaps', title: ['消除全部时间线空隙', 'Remove all timeline gaps'],
    description: ['将各轨道一起前移，收紧空白区间。', 'Shift tracks together to close empty intervals.'] },
  { id: 'transcribe-subtitles', title: ['本地转录选中片段为字幕', 'Transcribe selected clip to subtitles'],
    description: ['用本地转录引擎在字幕轨追加字幕。', 'Append captions using your local transcription engine.'] },
  { id: 'export-srt', title: ['导出 SRT 字幕文件', 'Export SRT subtitles'],
    description: ['选择位置并保存当前字幕轨。', 'Save the subtitle track to a file of your choice.'] }
] as const
export type RecipeId = typeof recipes[number]['id']
const project = useProjectStore.getState

type RecipeContext = Pick<ProjectStore, 'clips' | 'selectedClipId' | 'subtitles' | 'linkedGroups'>
export function recipeUnavailable(id: RecipeId, state: RecipeContext) {
  if (id === 'export-srt') return state.subtitles.some(c => !c.title) ? '' : t('需要字幕', 'Add subtitles first')
  if (id === 'remove-gaps') return state.clips.length ? '' : t('需要时间线片段', 'Add a timeline clip first')
  const clip = state.clips.find(c => c.id === state.selectedClipId)
  if (!clip) return t('请先选中片段', 'Select a clip first')
  if (id === 'split-scenes') return clip.track === 'video' && clip.mediaInfo.hasVideo ? '' : t('需要视频片段', 'Select a video clip')
  if (!clip.mediaInfo.hasAudio || (id === 'normalize-loudness' && !getLinkedAudioClipId(state.clips, state.linkedGroups, clip.id))) {
    return t('需要含音频的片段', 'Select a clip with audio')
  }
  return ''
}

function quietRanges(clip: AgentClipSummary, silences: TimelineMappedInterval[]) {
  const sorted = silences.flatMap(({ timelineStart: start, timelineEnd: end }) =>
    start !== null && end !== null && Number.isFinite(start) && Number.isFinite(end) &&
    start >= clip.startTime - 1e-7 && end <= clip.timelineEnd + 1e-7 && end > start
      ? [{ start: Math.max(start, clip.startTime), end: Math.min(end, clip.timelineEnd) }] : []
  ).sort((a, b) => a.start - b.start)
  const merged: typeof sorted = []
  for (const range of sorted) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push(range)
  }
  return merged
}

function cutSilences(clip: AgentClipSummary, silences: TimelineMappedInterval[], title: string) {
  const intervals = quietRanges(clip, silences)
  if (!intervals.length) return t('未检测到静音', 'No silence detected')
  return executeEditSequence(title, apply => {
    const toDelete: string[] = []
    for (const { start, end } of intervals.reverse()) {
      // After each split the original ID still addresses the unsplit left side.
      if (end < clip.timelineEnd) apply({ type: 'split_clip', clipId: clip.id, time: end })
      if (start === clip.startTime) toDelete.push(clip.id)
      else {
        const split = apply({ type: 'split_clip', clipId: clip.id, time: start })
        const { createdClipIds } = split.data as { createdClipIds: string[] }
        const tail = project().clips.find(c => createdClipIds.includes(c.id) && c.track === clip.track && c.trackIndex === clip.trackIndex)
        if (!tail) throw new Error(t('找不到分割后的静音片段', 'Could not identify the split silence segment'))
        toDelete.push(tail.id)
      }
    }
    apply({ type: 'delete_clips', clipIds: toDelete, closeGap: true })
  })
}

function checkedProject(expectedDocumentId?: string) {
  const current = project()
  if (current.loading || current.loadingProject || current.merging ||
      (expectedDocumentId !== undefined && current.documentId !== expectedDocumentId)) {
    throw new Error(t('项目已切换或正在加载、合并，请稍后重试。', 'The project changed or is busy loading or merging. Try again.'))
  }
  if (!commitProjectDrafts()) throw new Error(t('请先修正编辑器中的输入', 'Correct the invalid input in the editor first'))
  return project()
}

async function perform(id: RecipeId, title: string): Promise<AgentCommandResult | string> {
  const before = checkedProject()
  const unavailable = recipeUnavailable(id, before)
  if (unavailable) throw new Error(unavailable)
  if (id === 'remove-gaps') return executeAgentCommand({ type: 'remove_gaps' })
  if (id === 'export-srt') {
    const saved = await window.api.exportSubtitleFile('subtitles.srt', serializeSrt(before.subtitles))
    return saved ? t('字幕已保存', 'Subtitles saved') : t('已取消导出', 'Export cancelled')
  }
  const clip = summarizeClip(before.clips.find(c => c.id === before.selectedClipId)!, before)
  function checkTarget() {
    const now = checkedProject(before.documentId)
    if (now.documentId !== before.documentId || now.selectedClipId !== clip.id ||
        now.operationsByClip !== before.operationsByClip || now.documentRevision !== before.documentRevision) {
      throw new Error(t('分析期间项目或选区已更改，请重试。', 'Project or selection changed during analysis. Run the recipe again.'))
    }
  }
  switch (id) {
    case 'remove-silences': {
      const result = await window.api.analyzeSilence(clip.filePath, { clip, noiseDb: -35, minDuration: 0.45, padding: 0.06 })
      checkTarget()
      return cutSilences(clip, result.silences, title)
    }
    case 'split-scenes': {
      const result = await window.api.detectScenes(clip.filePath, { clip, threshold: 0.3, minInterval: 0.6 })
      checkTarget()
      const times = new Set(result.scenes.map(s => s.timelineTime).filter((time): time is number =>
        time !== null && time > clip.startTime + 0.01 && time < clip.timelineEnd - 0.01))
      if (!times.size) return t('未检测到画面切换', 'No scene cuts detected')
      return executeAgentCommand({ type: 'batch_edit', description: title, commands: Array.from(times).sort((a, b) => b - a)
        .map(time => ({ type: 'split_clip', clipId: clip.id, time })) })
    }
    case 'normalize-loudness': {
      const result = await window.api.analyzeLoudness(clip.filePath, { clip, targetLufs: -14 })
      checkTarget()
      return executeAgentCommand({ type: 'set_clip_operation', clipId: clip.id, operation: 'volume', params: { percent: result.recommendedVolumePercent } })
    }
    case 'transcribe-subtitles': {
      const result = await window.api.transcribeMedia(clip.filePath, { clip })
      checkTarget()
      const cues = mapTranscriptSegmentsToTimeline(result.segments, clip)
      if (!cues.length) return t('片段内未检测到语音', 'No speech in the visible clip')
      return executeAgentCommand({ type: 'replace_subtitles', append: true, cues })
    }
  }
}

export async function runRecipe(id: RecipeId): Promise<AgentActionLogEntry> {
  const start = Date.now()
  const recipe = recipes.find(item => item.id === id)!
  const title = t(recipe.title[0], recipe.title[1])
  const entry: AgentActionLogEntry = { id: crypto.randomUUID(), source: 'recipe', tool: id, summary: title,
    timestamp: new Date(start).toISOString(), status: 'running', mutated: false }
  const { ingestActivity } = useAgentUiStore.getState()
  ingestActivity({ type: 'start', entry })
  let finished: AgentActionLogEntry
  try {
    const result = await perform(id, title)
    if (typeof result !== 'string' && !result.ok) throw new Error(result.error ?? result.summary)
    const details = typeof result === 'string' ? { summary: result } : {
      summary: result.mutated ? title : t('时间线无需更改', 'Timeline already matches'),
      mutated: result.mutated, undoToken: result.undoToken, affectedClipIds: result.affectedClipIds,
      affectedSubtitleIds: result.affectedSubtitleIds, focusTime: result.focusTime
    }
    finished = { ...entry, ...details, status: 'success', durationMs: Date.now() - start }
  } catch (reason) {
    finished = { ...entry, status: 'error', error: reason instanceof Error ? reason.message : String(reason), durationMs: Date.now() - start }
  }
  ingestActivity({ type: finished.status === 'success' ? 'complete' : 'error', entry: finished })
  return finished
}
