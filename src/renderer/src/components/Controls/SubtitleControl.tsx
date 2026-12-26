import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Captions, Download, Mic, Plus, Search, Upload } from 'lucide-react'
import type { SubtitleCue } from '@shared/types'
import { parseSrt, parseVtt, searchSubtitleCues, serializeSrt } from '@shared/subtitle-utils'
import { transcriptToSubtitles } from '@shared/transcript-timing'
import { useProjectStore } from '../../stores/project-store'
import { summarizeClip } from '../../stores/agent-commands'
import { usePreferences } from '../../contexts/preferences'
import { formatTime } from '../../lib/utils'
import { Button, InspectorSection, ToggleGroup } from '../ui'
import ParamSlider from '../common/ParamSlider'
import { commitProjectDrafts } from '../../stores/project-drafts'
import CueEditor from './CueEditor'
import TitleControls, { AddTitleButton } from './TitleControls'

const project = useProjectStore.getState
const fieldClass = 'w-full rounded-sm border border-border-subtle bg-panel-muted px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent'
const icon = { size: 13, strokeWidth: 1.75, 'aria-hidden': true } as const

const rowHeight = 32
const windowRows = 14

function CueList({ visible, selectedId, seekTo }: {
  visible: SubtitleCue[]
  selectedId: string | null
  seekTo?: (time: number) => void
}) {
  const [scrollTop, setScrollTop] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const first = Math.max(0, Math.min(visible.length - windowRows, Math.floor(scrollTop / rowHeight) - 3))
  useLayoutEffect(() => {
    const element = list.current
    if (!element) return
    const index = visible.findIndex(cue => cue.id === selectedId)
    if (index < 0) return
    const y = index * rowHeight
    const height = element.clientHeight || 192
    if (y < element.scrollTop || y + rowHeight > element.scrollTop + height) {
      element.scrollTop = Math.max(0, y - 2 * rowHeight)
      setScrollTop(element.scrollTop)
    }
  }, [selectedId, visible])
  return <div ref={list} className="max-h-48 overflow-y-auto"
    onScroll={event => setScrollTop(event.currentTarget.scrollTop)}>
    <div style={{ height: visible.length * rowHeight, paddingTop: first * rowHeight }}>
      {visible.slice(first, first + windowRows).map((cue, i) => <button type="button" key={cue.id} aria-pressed={selectedId === cue.id}
        data-cue-row={first + i}
        className={`flex w-full items-center gap-2 rounded-xs px-2 text-left text-xs hover:bg-panel-hover ${selectedId === cue.id ? 'bg-accent/15 text-accent-soft' : 'text-text-secondary'}`}
        style={{ height: rowHeight }}
        onClick={() => {
          if (!commitProjectDrafts()) return
          ;(seekTo ?? project().setCurrentTime)(cue.startTime)
          project().selectSubtitle(cue.id)
        }}>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-text-muted">{formatTime(cue.startTime)}</span>
        <span className="truncate">{cue.text}</span>
      </button>)}
    </div>
  </div>
}

export default function SubtitleControl({ seekTo, onOpenAiSettings }: { seekTo?: (time: number) => void; onOpenAiSettings?: () => void }) {
  const { t } = usePreferences()
  const subtitles = useProjectStore(s => s.subtitles)
  const selectedId = useProjectStore(s => s.selectedSubtitleId)
  const style = useProjectStore(s => s.subtitleStyle)
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [needsEngine, setNeedsEngine] = useState(false)
  const selected = subtitles.find(cue => cue.id === selectedId)
  const visible = useMemo(() => searchSubtitleCues(subtitles, query), [subtitles, query])

  function append(cues: Omit<SubtitleCue, 'id'>[]) {
    const current = project()
    const combined = [...current.subtitles, ...cues]
    if (current.replaceSubtitles(combined).length !== combined.length) {
      throw new Error(t('字幕文本、时间或数量超出项目限制', 'Subtitle text, timing, or count exceeds project limits'))
    }
    setStatus(t(`已添加 ${cues.length} 条字幕`, `Added ${cues.length} cues`))
  }
  async function importFile() {
    try {
      if (!commitProjectDrafts()) return
      const { documentId } = project()
      const file = await window.api.importSubtitleFile()
      if (!file || project().documentId !== documentId) return
      const cues = file.format === 'vtt' ? parseVtt(file.content) : parseSrt(file.content)
      if (!cues.length) throw new Error(t('文件中没有有效字幕', 'No valid cues in this file'))
      append(cues)
    } catch (error) { setStatus(String(error)) }
  }
  async function exportFile() {
    try {
      if (!commitProjectDrafts()) return
      const saved = await window.api.exportSubtitleFile('subtitles.srt', serializeSrt(project().subtitles))
      if (saved) setStatus(t('已导出 SRT 字幕', 'Exported SRT subtitles'))
    } catch (error) { setStatus(String(error)) }
  }
  async function transcribe() {
    const initial = project()
    const clip = initial.clips.find(c => c.id === initial.selectedClipId && c.mediaInfo.hasAudio) ?? initial.clips.find(c => c.mediaInfo.hasAudio)
    if (!clip) { setStatus(t('请先导入含音频的素材', 'Import a clip with audio first')); return }
    setBusy(true)
    setNeedsEngine(false)
    setStatus(t('正在检查本地转录引擎…', 'Checking local transcription engines…'))
    try {
      if (!(await window.api.detectTranscriptionEngines()).ready) {
        setNeedsEngine(true)
        setStatus(t('未检测到转录引擎。在 AI 设置中选择 Whisper 程序与模型，或填写本机服务地址。',
          'No transcription engine detected. Choose a Whisper binary and model or enter a loopback service URL in AI Settings.'))
        return
      }
      setStatus(t(`正在本地转录 ${clip.filePath.split(/[\\/]/).pop()}…`, `Transcribing ${clip.filePath.split(/[\\/]/).pop()} locally…`))
      const transcript = await window.api.transcribeMedia(clip.filePath, { clip: summarizeClip(clip, initial) })
      const current = project()
      const target = current.clips.find(c => c.id === clip.id && c.filePath === clip.filePath)
      if (current.documentId !== initial.documentId || !target) throw new Error(t('原片段已从时间线移除', 'The source clip was removed from the timeline'))
      const cues = transcriptToSubtitles(transcript, summarizeClip(target, current))
      if (cues.length) append(cues)
      else setStatus(t('片段范围内没有识别到对白', 'No dialogue found in the visible clip range'))
    } catch (error) { setStatus(String(error)) } finally { setBusy(false) }
  }
  return <>
    <div className="space-y-3 p-3">
      <div className="grid grid-cols-2 gap-1.5">
        <AddTitleButton />
        <Button size="sm" leadingIcon={<Plus {...icon} />} onClick={() => {
          const startTime = project().currentTime
          const cue = project().addSubtitle({ text: t('新字幕', 'New subtitle'), startTime, endTime: startTime + 2 })
          if (cue) { setQuery(''); project().selectSubtitle(cue.id); setStatus('') }
          else setStatus(t('已达到字幕数量上限', 'Subtitle limit reached'))
        }}>{t('新增', 'Add')}</Button>
        <Button size="sm" leadingIcon={<Mic {...icon} />} loading={busy} onClick={transcribe}>{t('本地转录', 'Transcribe')}</Button>
        <Button size="sm" leadingIcon={<Upload {...icon} />} onClick={importFile}>{t('导入 SRT', 'Import')}</Button>
        <Button size="sm" className="col-span-2" leadingIcon={<Download {...icon} />} disabled={!subtitles.some(c => !c.title)} onClick={exportFile}>{t('导出 SRT', 'Export')}</Button>
      </div>
      {status && <p role="status" className="break-words text-xs leading-relaxed text-text-secondary">{status}</p>}
      {needsEngine && onOpenAiSettings && <Button size="sm" onClick={onOpenAiSettings}>{t('配置本地转录引擎', 'Configure local ASR')}</Button>}
      <label className="relative block">
        <Search {...icon} className="pointer-events-none absolute left-2 top-2 text-text-muted" />
        <input type="search" aria-label={t('搜索字幕', 'Search cues')} placeholder={t('搜索字幕', 'Search cues')}
          value={query} onChange={e => setQuery(e.target.value)} className={fieldClass + ' pl-7'} />
      </label>
      <CueList key={query} visible={visible} selectedId={selectedId} seekTo={seekTo} />
      {!visible.length && query && <p className="px-2 text-xs text-text-muted">{t('没有匹配的字幕', 'No matching cues')}</p>}
      {selected && <CueEditor key={selected.id} cue={selected} />}
      {selected?.title && <TitleControls cue={selected} />}
    </div>
    {!selected?.title && <InspectorSection title={t('字幕样式', 'Subtitle style')} storageKey="subtitle-style" icon={<Captions {...icon} />}>
      <div className="space-y-3">
        <ToggleGroup label={t('位置', 'Position')} value={style.position}
          onChange={position => project().setSubtitleStyle({ position })}
          options={[{ value: 'top', label: t('顶部', 'Top') }, { value: 'center', label: t('居中', 'Center') }, { value: 'bottom', label: t('底部', 'Bottom') }]} />
        <label className="flex items-center justify-between text-xs text-text-secondary">{t('字体颜色', 'Font color')}
          <input type="color" value={style.fontColor} onChange={e => project().setSubtitleStyle({ fontColor: e.target.value })} />
        </label>
        {([
          ['fontSize', t('字号', 'Font size'), 12, 160, 'px'],
          ['backgroundOpacity', t('背景不透明度', 'Background opacity'), 0, 100, '%'],
          ['outlineWidth', t('描边宽度', 'Outline width'), 0, 12, 'px'],
          ['marginV', t('垂直边距', 'Vertical margin'), 0, 400, 'px']
        ] as const).map(([key, label, min, max, unit]) => <ParamSlider key={key} label={label} min={min} max={max} step={1}
          unit={unit} value={style[key]} onChange={(value, options) => project().setSubtitleStyle({ [key]: value }, options)} />)}
      </div>
    </InspectorSection>}
  </>
}
