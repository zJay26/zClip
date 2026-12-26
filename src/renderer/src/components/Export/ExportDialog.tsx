// ============================================================
// ExportDialog — 导出选项弹窗: 分辨率/质量选择 + 进度条
// 导出成功后自动关闭
// ============================================================

import React, { useEffect, useRef, useState } from 'react'
import { pipelineNote, useExport, type ExportScope } from '../../hooks/useExport'
import { useProjectStore } from '../../stores/project-store'
import { useShallow } from 'zustand/react/shallow'
import type {
  ExportAcceleration, ExportCustomOptions,
  ExportFormat,
  GifDither,
  GifLoopMode,
  H264Preset,
  PcmBitDepth,
  QualityPreset,
  ResolutionPreset,
  SubtitleExportMode
} from '../../../../shared/types'
import { EXPORT_QUALITY_PROFILES } from '../../../../shared/export-quality-presets'
import { getSoftSubtitleCodec } from '../../../../shared/subtitle-utils'
import { BatchRanges, clipRows, rangeValues, type RangeRow } from './BatchRanges'
import { validBatchRanges } from '@shared/export-batch'
import { supportsTargetSize, targetRates } from '@shared/target-size'
import { getClipTimelineRange } from '@shared/timeline-utils'
import { AlertTriangle, Download, SlidersHorizontal } from 'lucide-react'
import { Button, Dialog, ProgressBar, ToggleGroup } from '../ui'
import { cx, formatTime, parseTime } from '../../lib/utils'
import { translate, usePreferences } from '../../contexts/preferences'

interface ExportDialogProps {
  open: boolean
  onClose: () => void
  originRef?: React.RefObject<HTMLElement | null>
}

const RESOLUTIONS: { value: ResolutionPreset; label: string; labelEn?: string }[] = [
  { value: 'original', label: '原始', labelEn: 'Original' },
  { value: '1080p', label: '1080p' },
  { value: '720p', label: '720p' },
  { value: '480p', label: '480p' }
]

const QUALITIES: { value: QualityPreset; label: string; labelEn: string }[] = [
  { value: 'ultra_high', label: '超高', labelEn: 'Ultra' },
  { value: 'high', label: '高', labelEn: 'High' },
  { value: 'medium', label: '中', labelEn: 'Medium' },
  { value: 'low', label: '低', labelEn: 'Low' },
  { value: 'ultra_low', label: '超低', labelEn: 'Lowest' },
  { value: 'custom', label: '自定义', labelEn: 'Custom' }
]

interface FormatOption {
  value: ExportFormat
  name: string
  detail: string
  detailEn?: string
}

const VIDEO_FORMATS: FormatOption[] = [
  { value: 'mp4', name: 'MP4', detail: 'H.264 + AAC' },
  { value: 'mov', name: 'MOV', detail: 'H.264 + AAC' },
  { value: 'mkv', name: 'MKV', detail: 'H.264 + AAC' },
  { value: 'webm', name: 'WebM', detail: 'VP9 + Opus' },
  { value: 'gif', name: 'GIF', detail: '动画图像', detailEn: 'Animated image' },
  { value: 'webp', name: 'WebP', detail: '动画图像', detailEn: 'Animated image' }
]

const AUDIO_FORMATS: FormatOption[] = [
  { value: 'mp3', name: 'MP3', detail: '通用有损', detailEn: 'Universal lossy' },
  { value: 'aac', name: 'AAC', detail: '高效有损', detailEn: 'Efficient lossy' },
  { value: 'opus', name: 'Opus', detail: '低码率优选', detailEn: 'Best at low bitrates' },
  { value: 'wav', name: 'WAV', detail: '无压缩', detailEn: 'Uncompressed' },
  { value: 'flac', name: 'FLAC', detail: '无损压缩', detailEn: 'Lossless' }
]

const HARDWARE_ENCODER_NAMES: Record<string, string> = {
  h264_nvenc: 'NVIDIA NVENC', h264_qsv: 'Intel Quick Sync', h264_amf: 'AMD AMF'
}
const H264_PRESETS: { value: H264Preset; label: string }[] = [
  { value: 'ultrafast', label: '最快' },
  { value: 'superfast', label: '超快' },
  { value: 'veryfast', label: '很快' },
  { value: 'faster', label: '较快' },
  { value: 'fast', label: '快' },
  { value: 'medium', label: '中等' },
  { value: 'slow', label: '慢' },
  { value: 'slower', label: '较慢' },
  { value: 'veryslow', label: '很慢' }
]

const DEFAULT_CUSTOM_OPTIONS: ExportCustomOptions = {
  crf: 23,
  h264Preset: 'medium',
  vp9CpuUsed: 4,
  audioBitrateKbps: 192,
  animatedFps: 15,
  webpQuality: 75,
  webpCompressionLevel: 4,
  gifColors: 256,
  gifDither: 'sierra2_4a',
  audioSampleRate: 48_000,
  pcmBitDepth: 16,
  flacCompressionLevel: 5
}

type ExportStep = 'configure' | 'running'
type ExportMode = 'timeline' | 'selection' | 'range' | 'batch'
type NumericCustomOptionKey =
  | 'crf'
  | 'videoBitrateKbps'
  | 'audioBitrateKbps'
  | 'vp9CpuUsed'
  | 'animatedFps'
  | 'webpQuality'
  | 'webpCompressionLevel'
  | 'gifColors'
  | 'audioSampleRate'
  | 'flacCompressionLevel'

function getQualityDescription(quality: QualityPreset, format: ExportFormat): string {
  if (quality === 'custom') return translate('手动设置当前格式支持的质量参数', 'Set supported quality parameters manually')
  const profile = EXPORT_QUALITY_PROFILES[quality]
  const sampleRateKHz = profile.audioSampleRateCap === 22_050
    ? '22.05'
    : String(profile.audioSampleRateCap / 1000)

  if (format === 'mp4' || format === 'mov' || format === 'mkv') {
    const speedNote = quality === 'ultra_high'
      ? translate('慢速精细编码 · ', 'Slow precision encoding · ')
      : quality === 'low' || quality === 'ultra_low'
        ? translate('快速编码 · ', 'Fast encoding · ')
        : ''
    return `CRF ${profile.crf} · ${speedNote}AAC ${profile.aacBitrateKbps} kbps`
  }
  if (format === 'webm') {
    return `VP9 CRF ${profile.vp9Crf} · Opus ${profile.opusBitrateKbps} kbps`
  }
  if (format === 'gif') {
    const paletteNote = profile.gifNewPalette
      ? translate('逐帧调色板', 'Per-frame palette')
      : profile.gifDither === 'bayer'
        ? translate('体积优先抖动', 'Size-first dithering')
        : translate('高质量抖动', 'High-quality dithering')
    return translate(
      `最高 ${profile.animatedFps} FPS · ${profile.gifMaxColors} 色 · ${paletteNote}`,
      `Up to ${profile.animatedFps} FPS · ${profile.gifMaxColors} colors · ${paletteNote}`
    )
  }
  if (format === 'webp') {
    return translate(`质量 ${profile.webpQuality} · 最高 ${profile.animatedFps} FPS`, `Quality ${profile.webpQuality} · Up to ${profile.animatedFps} FPS`)
  }
  if (format === 'mp3') {
    return `${profile.mp3BitrateKbps} kbps`
  }
  if (format === 'aac') {
    return `${profile.aacBitrateKbps} kbps`
  }
  if (format === 'opus') {
    return `${profile.opusBitrateKbps} kbps`
  }
  if (format === 'wav') {
    return translate(`最高 ${sampleRateKHz} kHz · ${profile.pcmBitDepth}-bit PCM`, `Up to ${sampleRateKHz} kHz · ${profile.pcmBitDepth}-bit PCM`)
  }
  return translate(
    `最高 ${sampleRateKHz} kHz · ${Math.min(24, profile.pcmBitDepth)}-bit · 压缩级别 ${profile.flacCompressionLevel}`,
    `Up to ${sampleRateKHz} kHz · ${Math.min(24, profile.pcmBitDepth)}-bit · Compression ${profile.flacCompressionLevel}`
  )
}

function parseSpeedValue(speed: string | undefined): number | null {
  if (!speed) return null
  const match = speed.match(/(\d+(?:\.\d+)?)x/i)
  if (!match) return null
  const value = Number(match[1])
  return Number.isFinite(value) && value > 0 ? value : null
}

function getSpeedLevel(speedValue: number): string {
  if (speedValue < 0.8) return translate('较慢', 'Slow')
  if (speedValue < 1.2) return translate('接近实时', 'Near real time')
  if (speedValue < 2.0) return translate('较快', 'Fast')
  return translate('很快', 'Very fast')
}

function formatEtaText(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds))
  if (safe <= 1) return translate('即将完成', 'Almost done')
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const secs = safe % 60
  if (hours > 0) return translate(`${hours}小时${minutes}分${secs}秒`, `${hours}h ${minutes}m ${secs}s`)
  if (minutes > 0) return translate(`${minutes}分${secs}秒`, `${minutes}m ${secs}s`)
  return translate(`${secs}秒`, `${secs}s`)
}

function isAnimatedImageFormat(format: ExportFormat): boolean {
  return format === 'gif' || format === 'webp'
}

function parseBoundedIntInput(value: string, min: number, max: number): number | undefined {
  if (value.trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return undefined
  return Math.max(min, Math.min(max, Math.round(parsed)))
}

const Field: React.FC<{ label: string; hint?: React.ReactNode; children: React.ReactNode; className?: string }> = ({ label, hint, children, className }) => (
  <div className={className}>
    <div className="mb-1.5 flex items-baseline justify-between gap-3">
      <span className="ui-label">{label}</span>
      {hint && <span className="min-w-0 truncate text-[11px] text-text-muted">{hint}</span>}
    </div>
    {children}
  </div>
)

const Stat: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="rounded-sm bg-panel-muted px-3 py-2.5">
    <p className="text-[11px] text-text-muted">{label}</p>
    <p className="mt-1 text-sm font-semibold tabular-nums text-text-primary">{value}</p>
  </div>
)

const ExportDialog: React.FC<ExportDialogProps> = ({ open, onClose, originRef }) => {
  const { t } = usePreferences()
  const [resolution, setResolution] = useState<ResolutionPreset>('original')
  const [quality, setQuality] = useState<QualityPreset>('high')
  const [customOptions, setCustomOptions] = useState<ExportCustomOptions>(DEFAULT_CUSTOM_OPTIONS)
  const [format, setFormat] = useState<ExportFormat>('mp4')
  const [subtitleMode, setSubtitleMode] = useState<SubtitleExportMode>('burn_in')
  const [gifLoop, setGifLoop] = useState<GifLoopMode>('infinite')
  const [exportMode, setExportMode] = useState<ExportMode>('timeline')
  const [rows, setRows] = useState<RangeRow[]>([])
  const [acceleration, setAcceleration] = useState<ExportAcceleration>('auto')
  const [limitSize, setLimitSize] = useState(false)
  const [sizeText, setSizeText] = useState('25')
  const sizeMode = limitSize && supportsTargetSize(format)
  const [rangeStartText, setRangeStartText] = useState('00:00.00')
  const [rangeEndText, setRangeEndText] = useState('00:00.00')
  const [step, setStep] = useState<ExportStep>('configure')
  const [etaFallbackText, setEtaFallbackText] = useState('')
  const configureScrollRef = useRef<HTMLDivElement>(null)
  const prevFormatRef = useRef<ExportFormat>(format)
  const etaEstimatorRef = useRef<{ percent: number; ts: number; etaSec: number | null } | null>(null)
  const { mediaInfo, clips, selectedClipIds, timelineDuration, hasSubtitles } = useProjectStore(useShallow((state) => ({
    hasSubtitles: state.subtitles.some(cue => !cue.title),
    mediaInfo: state.mediaInfo,
    clips: state.clips,
    selectedClipIds: state.selectedClipIds,
    timelineDuration: state.timelineDuration
  })))
  const batchValid = validBatchRanges(rangeValues(rows), timelineDuration)
  const hasAnyVideo = clips.some((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo)
  const isAudioOnly = clips.length > 0 ? !hasAnyVideo : mediaInfo ? !mediaInfo.hasVideo : false
  const selectedClips = clips.filter((clip) => selectedClipIds.includes(clip.id))
  const selectedHasVideo = selectedClips.some((clip) => clip.track === 'video' && clip.mediaInfo.hasVideo)
  const effectiveAudioOnly =
    exportMode === 'selection' && selectedClipIds.length > 0
      ? !selectedHasVideo
      : isAudioOnly

  const formatOptions = effectiveAudioOnly ? AUDIO_FORMATS : VIDEO_FORMATS
  const animatedFormat = isAnimatedImageFormat(format)
  const supportsSoft = getSoftSubtitleCodec(format) !== null
  useEffect(() => {
    if (subtitleMode === 'soft' && !supportsSoft) setSubtitleMode('burn_in')
  }, [subtitleMode, supportsSoft])
  const h264Format = ['mp4', 'mov', 'mkv'].includes(format)
  const supportsAudioBitrate = ['mp3', 'aac', 'opus', 'mp4', 'mov', 'mkv', 'webm'].includes(format)
  const customAudioBitrateMax = format === 'mp3' ? 320 : format === 'opus' || format === 'webm' ? 510 : 512
  const losslessAudioFormat = format === 'wav' || format === 'flac'
  const showCustomCrf = quality === 'custom' && !effectiveAudioOnly && !animatedFormat
  const showCustomVideoBitrate = quality === 'custom' && !effectiveAudioOnly && !animatedFormat
  const showCustomH264Preset = showCustomVideoBitrate && h264Format
  const showCustomVp9CpuUsed = showCustomVideoBitrate && format === 'webm'
  const showCustomAudioBitrate = quality === 'custom' && !animatedFormat && supportsAudioBitrate
  const showCustomAnimatedFps = quality === 'custom' && !effectiveAudioOnly && animatedFormat
  const showCustomWebpQuality = quality === 'custom' && format === 'webp'
  const showCustomGifOptions = quality === 'custom' && format === 'gif'
  const showCustomLosslessAudioOptions = quality === 'custom' && losslessAudioFormat

  const setCustomNumber = (key: NumericCustomOptionKey, value: string, min: number, max: number): void => {
    const next = parseBoundedIntInput(value, min, max)
    setCustomOptions((prev) => ({ ...prev, [key]: next }))
  }

  // Pass onClose as onComplete — dialog auto-closes after export success
  const { startExport, cancelExport, exporting, exportProgress, batchResult, batchNumber } = useExport({
    onComplete: onClose
  })

  useEffect(() => {
    if (effectiveAudioOnly && !AUDIO_FORMATS.find((f) => f.value === format)) {
      setFormat('mp3')
    }
    if (!effectiveAudioOnly && !VIDEO_FORMATS.find((f) => f.value === format)) {
      setFormat('mp4')
    }
  }, [format, effectiveAudioOnly])

  useEffect(() => {
    if (open && !exporting) {
      setStep('configure')
      setLimitSize(false)
      setExportMode('timeline')
      setRangeStartText('00:00.00')
      setRangeEndText(formatTime(timelineDuration))
      if (!effectiveAudioOnly) {
        setFormat('mp4')
      }
      const host = configureScrollRef.current
      if (host) {
        requestAnimationFrame(() => {
          host.scrollTo({ top: 0, behavior: 'auto' })
        })
      }
    }
  }, [open])

  useEffect(() => {
    if (!exporting) {
      etaEstimatorRef.current = null
      setEtaFallbackText('')
    }
  }, [exporting])

  useEffect(() => {
    if (!exportProgress) return
    if (exportProgress.eta) {
      setEtaFallbackText(exportProgress.eta)
      return
    }

    const now = Date.now()
    const percent = Number.isFinite(exportProgress.percent) ? exportProgress.percent : 0
    if (percent >= 99.6) {
      setEtaFallbackText(translate('即将完成', 'Almost done'))
      return
    }

    const prev = etaEstimatorRef.current
    let nextEtaSec: number | null = prev?.etaSec ?? null
    if (prev) {
      const deltaPercent = percent - prev.percent
      const deltaSec = (now - prev.ts) / 1000
      if (deltaPercent > 0.03 && deltaSec > 0.2) {
        const rate = deltaPercent / deltaSec
        if (Number.isFinite(rate) && rate > 0) {
          const instantEta = Math.max(0, (100 - percent) / rate)
          nextEtaSec = nextEtaSec === null ? instantEta : nextEtaSec * 0.65 + instantEta * 0.35
        }
      } else if (nextEtaSec !== null) {
        nextEtaSec = Math.max(0, nextEtaSec - Math.max(0, (now - prev.ts) / 1000))
      }
    }

    etaEstimatorRef.current = { percent, ts: now, etaSec: nextEtaSec }
    setEtaFallbackText(nextEtaSec === null ? '' : formatEtaText(nextEtaSec))
  }, [exportProgress])

  useEffect(() => {
    const prevFormat = prevFormatRef.current
    prevFormatRef.current = format
    if (!open || !isAnimatedImageFormat(format) || prevFormat === format) return
    const host = configureScrollRef.current
    if (!host) return
    requestAnimationFrame(() => {
      host.scrollTo({ top: host.scrollHeight, behavior: 'smooth' })
    })
  }, [format, open])

  if (!open) return null

  const handleExport = async (): Promise<void> => {
    let scope: ExportScope = { mode: 'timeline' }
    if (exportMode === 'batch') {
      scope = { mode: 'batch', ranges: rangeValues(rows) }
    } else if (exportMode === 'selection') {
      scope = { mode: 'selection' }
    } else if (exportMode === 'range') {
      const startTime = parseTime(rangeStartText)
      const endTime = rangeEndText === formatTime(timelineDuration) ? timelineDuration : parseTime(rangeEndText)
      if (startTime === null || endTime === null || endTime <= startTime) {
        return
      }
      scope = { mode: 'range', startTime, endTime }
    }
    setStep('running')
    const started = await startExport(
      effectiveAudioOnly ? 'original' : resolution,
      quality,
      format,
      gifLoop,
      scope,
      customOptions,
      hasSubtitles && !effectiveAudioOnly ? subtitleMode : undefined,
      sizeMode ? Number(sizeText) : undefined,
      h264Format && !effectiveAudioOnly && !sizeMode ? acceleration : undefined
    )
    if (!started) {
      setStep('configure')
    }
  }

  const handleClose = (): void => {
    cancelExport()
    onClose()
  }

  const parsedRangeStart = parseTime(rangeStartText)
  const parsedRangeEnd = rangeEndText === formatTime(timelineDuration) ? timelineDuration : parseTime(rangeEndText)
  const rangeValid =
    exportMode !== 'range' ||
    (parsedRangeStart !== null &&
      parsedRangeEnd !== null &&
      parsedRangeEnd > parsedRangeStart &&
      parsedRangeStart >= 0 &&
      parsedRangeEnd <= Math.max(timelineDuration, 0.001))
  let budget = ''
  if (sizeMode) {
    const selection = selectedClips.map(c => getClipTimelineRange(c, useProjectStore.getState().operationsByClip))
    const duration = exportMode === 'range' ? (parsedRangeEnd ?? 0) - (parsedRangeStart ?? 0)
      : exportMode === 'batch' ? Math.max(...rangeValues(rows).map(r => r.endTime - r.startTime))
      : exportMode === 'selection' ? Math.max(...selection.map(r => r.end)) - Math.min(...selection.map(r => r.start))
      : timelineDuration
    try {
      const audio = (exportMode === 'selection' ? selectedClips : clips).some(c => c.mediaInfo.hasAudio)
      const rates = targetRates(Number(sizeText), duration, audio)
      budget = t('视频约 ', 'Video ≈ ') + rates.videoBitrateKbps + ' kbps'
    } catch { /* invalid size/range is shown inline */ }
  }
  const canStartExport = Boolean(format && quality) && (!sizeMode || !!budget) &&
    (exportMode !== 'batch' || batchValid) &&
    rangeValid &&
    (exportMode !== 'selection' || selectedClipIds.length > 0)
  const pipeline = exportProgress?.pipeline
  const progressPercentText = exportProgress ? `${exportProgress.percent.toFixed(1)}%` : t('准备中…', 'Preparing…')
  const speedValue = parseSpeedValue(exportProgress?.speed)
  const progressSpeedText = speedValue
    ? t(`${getSpeedLevel(speedValue)}（${speedValue.toFixed(speedValue >= 10 ? 0 : 1)}x）`, `${getSpeedLevel(speedValue)} (${speedValue.toFixed(speedValue >= 10 ? 0 : 1)}x)`)
    : exportProgress
      ? t('获取中…', 'Measuring…')
      : t('准备中…', 'Preparing…')
  const progressEtaText = exportProgress
    ? exportProgress.percent >= 99.8
      ? t('即将完成', 'Almost done')
      : exportProgress.eta
        ? t(`约 ${exportProgress.eta}`, `About ${exportProgress.eta}`)
        : etaFallbackText
          ? t(`约 ${etaFallbackText}`, `About ${etaFallbackText}`)
        : exportProgress.percent < 1
          ? t('准备中…', 'Preparing…')
          : t('估算中…', 'Estimating…')
    : t('准备中…', 'Preparing…')

  const hasCustomFields = quality === 'custom'
  const rangeDuration = exportMode === 'range'
    ? (parsedRangeStart !== null && parsedRangeEnd !== null && rangeValid ? parsedRangeEnd - parsedRangeStart : null)
    : exportMode === 'timeline'
      ? timelineDuration
      : null
  const activeFormat = formatOptions.find((item) => item.value === format)
  const summary = [
    activeFormat?.name,
    sizeMode ? '≤ ' + sizeText + ' MB' : null,
    effectiveAudioOnly ? null : (resolution === 'original' ? t('原始分辨率', 'Original resolution') : resolution),
    exportMode === 'batch' ? t(`${rows.length} 个文件`, `${rows.length} files`) :
      rangeDuration !== null ? formatTime(rangeDuration) : t(`${selectedClipIds.length} 个片段`, `${selectedClipIds.length} clips`)
  ].filter(Boolean).join(' · ')

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      originRef={originRef}
      closeOnBackdrop={!exporting}
      className="w-[640px]"
      title={effectiveAudioOnly ? t('导出音频', 'Export audio') : t('导出视频', 'Export video')}
      description={step === 'configure' && !exporting
        ? t('选好格式与质量，下一步选择保存位置。', 'Pick a format and quality, then choose where to save.')
        : undefined}
    >
      {!exporting && step === 'configure' && (
        <div className="flex max-h-[68vh] flex-col">
          <div ref={configureScrollRef} className="-mx-1 min-h-0 flex-1 space-y-5 overflow-y-auto px-1 pb-4">
            <Field label={t('格式', 'Format')}>
              <div
                role="group"
                aria-label={t('格式', 'Format')}
                className={cx('grid gap-1.5', effectiveAudioOnly ? 'grid-cols-5' : 'grid-cols-3 sm:grid-cols-6')}
              >
                {formatOptions.map((item) => {
                  const selected = format === item.value
                  return (
                    <button
                      key={item.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setFormat(item.value)}
                      className={cx(
                        'flex min-h-[52px] flex-col items-start justify-center rounded-sm border px-2.5 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent',
                        selected
                          ? 'border-accent/50 bg-accent/15'
                          : 'border-transparent bg-panel-muted hover:bg-panel-hover'
                      )}
                    >
                      <span className={cx('text-xs font-semibold', selected ? 'text-accent-soft' : 'text-text-primary')}>{item.name}</span>
                      <span className="mt-0.5 max-w-full truncate text-[10px] text-text-muted">{item.detailEn ? t(item.detail, item.detailEn) : item.detail}</span>
                    </button>
                  )
                })}
              </div>
            </Field>

            <div className="grid gap-3">
              {!effectiveAudioOnly && (
                <Field label={t('分辨率', 'Resolution')}>
                  <ToggleGroup<ResolutionPreset>
                    label={t('分辨率', 'Resolution')}
                    size="md"
                    value={resolution}
                    onChange={setResolution}
                    options={RESOLUTIONS.map((item) => ({ value: item.value, label: item.labelEn ? t(item.label, item.labelEn) : item.label }))}
                  />
                </Field>
              )}
              <Field label={t('导出范围', 'Export range')} hint={t(`时间线总长 ${formatTime(timelineDuration)}`, `Timeline ${formatTime(timelineDuration)}`)}>
                <ToggleGroup<ExportMode>
                  label={t('导出范围', 'Export range')}
                  size="md"
                  value={exportMode}
                  onChange={mode => {
                    if (mode === 'batch' && !rows.length) setRows(clipRows())
                    setExportMode(mode)
                  }}
                  options={[
                    { value: 'timeline', label: t('整条时间线', 'Timeline') },
                    { value: 'selection', label: t(`所选片段 (${selectedClipIds.length})`, `Selection (${selectedClipIds.length})`), disabled: selectedClipIds.length === 0 },
                    { value: 'range', label: t('自定义', 'Custom') },
                    { value: 'batch', label: t('批量导出', 'Batch') }
                  ]}
                />
              </Field>
            </div>

            {hasSubtitles && !effectiveAudioOnly && (
              <Field label={t('字幕', 'Subtitles')}>
                <ToggleGroup<SubtitleExportMode>
                  label={t('字幕', 'Subtitles')}
                  value={subtitleMode}
                  onChange={setSubtitleMode}
                  options={[
                    { value: 'burn_in', label: t('烧录画面', 'Burn in') },
                    { value: 'soft', label: t('软字幕轨', 'Soft'), disabled: !supportsSoft },
                    { value: 'none', label: t('无', 'None') }
                  ]}
                />
              </Field>
            )}
            {exportMode === 'range' && (
              <div className="grid grid-cols-2 gap-3 rounded-sm bg-panel-muted/60 p-3">
                <label>
                  <span className="mb-1 block text-[11px] text-text-muted">{t('开始', 'Start')}</span>
                  <input
                    className={`ui-input w-full font-mono tabular-nums ${rangeValid ? '' : '!border-danger/70'}`}
                    value={rangeStartText}
                    onChange={(e) => setRangeStartText(e.target.value)}
                  />
                </label>
                <label>
                  <span className="mb-1 block text-[11px] text-text-muted">{t('结束', 'End')}</span>
                  <input
                    className={`ui-input w-full font-mono tabular-nums ${rangeValid ? '' : '!border-danger/70'}`}
                    value={rangeEndText}
                    onChange={(e) => setRangeEndText(e.target.value)}
                  />
                </label>
                {!rangeValid && (
                  <p className="col-span-2 text-[11px] text-danger">
                    {t('结束时间需晚于开始时间，且都在时间线范围内。', 'The end must be after the start, and both must be within the timeline.')}
                  </p>
                )}
              </div>
            )}

            {h264Format && !effectiveAudioOnly && !sizeMode && (
              <label className="block space-y-1 text-xs text-text-secondary">
                <span>{t('视频硬件加速', 'Video acceleration')}</span>
                <select className="ui-input w-full" value={acceleration}
                  onChange={(event) => setAcceleration(event.target.value as ExportAcceleration)}>
                  <option value="auto">{t('自动（优先硬件编码）', 'Auto (prefer hardware encoding)')}</option>
                  <option value="prefer-hardware-decode">{t('含滤镜时也尝试硬件解码', 'Try hardware decoding with filters too')}</option>
                  <option value="software">{t('仅使用 CPU', 'CPU only')}</option>
                </select>
                {acceleration === 'prefer-hardware-decode' && <span className="block text-text-muted">
                  {t('字幕、转场和多轨画面仍由 CPU 合成。传回内存的开销因设备而异。',
                    'Subtitles, transitions and layers use CPU compositing. Frame transfer costs vary by device.')}
                </span>}
              </label>
            )}
            {exportMode === 'batch' && <>
              <BatchRanges rows={rows} onChange={setRows} valid={batchValid} />
              {batchResult?.files.map((file,i) => file.error && <p role="alert" key={file.outputPath} className="text-xs text-danger">
                #{i+1} {file.error}
              </p>)}
            </>}
            {supportsTargetSize(format) && <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-2"><input type="checkbox" checked={limitSize}
                onChange={e => setLimitSize(e.target.checked)} />
                {t('限制每个文件大小', 'Limit each file size')}</label>
              {sizeMode && <>
                <input aria-label={t('目标大小 (MB)', 'Target size (MB)')} type="number" min="0.1" step="any"
                  className="ui-input w-24 font-mono" value={sizeText} onChange={e => setSizeText(e.target.value)} /> MB
                <span className={budget ? 'text-text-muted' : 'text-danger'}>{budget
                  ? budget + t(' · 自动分配码率', ' · Automatic bitrate')
                  : t('请检查范围或提高大小上限', 'Check the range or raise the limit')}</span>
              </>}
            </div>}
            {!sizeMode && <Field label={t('质量', 'Quality')} hint={getQualityDescription(quality, format)}>
              <ToggleGroup<QualityPreset>
                label={t('质量', 'Quality')}
                size="md"
                value={quality}
                onChange={setQuality}
                options={QUALITIES.map((item) => ({
                  value: item.value,
                  label: t(item.label, item.labelEn),
                  icon: item.value === 'custom' ? <SlidersHorizontal aria-hidden size={12} /> : undefined
                }))}
              />
              {hasCustomFields && (
                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2.5 rounded-sm bg-panel-muted/60 p-3 sm:grid-cols-3">
                  {showCustomCrf && (
                    <label>
                      <span className="mb-1 block text-[11px] text-text-muted">CRF</span>
                      <input
                        type="number"
                        min={0}
                        max={51}
                        className="ui-input w-full"
                        value={customOptions.crf ?? ''}
                        onChange={(e) => setCustomNumber('crf', e.target.value, 0, 51)}
                      />
                    </label>
                  )}
                  {showCustomVideoBitrate && (
                    <label>
                      <span className="mb-1 block text-[11px] text-text-muted">{t('视频码率 kbps', 'Video bitrate kbps')}</span>
                      <input
                        type="number"
                        min={64}
                        max={200000}
                        className="ui-input w-full"
                        value={customOptions.videoBitrateKbps ?? ''}
                        onChange={(e) => setCustomNumber('videoBitrateKbps', e.target.value, 64, 200000)}
                      />
                    </label>
                  )}
                  {showCustomH264Preset && (
                    <label>
                      <span className="mb-1 block text-[11px] text-text-muted">{t('H.264 编码速度预设', 'H.264 preset')}</span>
                      <select
                        className="ui-input w-full"
                        value={customOptions.h264Preset ?? 'medium'}
                        onChange={(e) =>
                          setCustomOptions((prev) => ({ ...prev, h264Preset: e.target.value as H264Preset }))
                        }
                      >
                        {H264_PRESETS.map((preset) => (
                          <option key={preset.value} value={preset.value}>
                            {t(preset.label, preset.value)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {showCustomVp9CpuUsed && (
                    <label>
                      <span className="mb-1 block text-[11px] text-text-muted">{t('VP9 编码速度等级', 'VP9 CPU-used')}</span>
                      <input
                        type="number"
                        min={0}
                        max={8}
                        className="ui-input w-full"
                        value={customOptions.vp9CpuUsed ?? ''}
                        onChange={(e) => setCustomNumber('vp9CpuUsed', e.target.value, 0, 8)}
                      />
                    </label>
                  )}
                  {showCustomAudioBitrate && (
                    <label>
                      <span className="mb-1 block text-[11px] text-text-muted">{t('音频码率 kbps', 'Audio bitrate kbps')}</span>
                      <input
                        type="number"
                        min={32}
                        max={customAudioBitrateMax}
                        className="ui-input w-full"
                        value={customOptions.audioBitrateKbps ?? ''}
                        onChange={(e) =>
                          setCustomNumber('audioBitrateKbps', e.target.value, 32, customAudioBitrateMax)
                        }
                      />
                    </label>
                  )}
                  {showCustomAnimatedFps && (
                    <label>
                      <span className="mb-1 block text-[11px] text-text-muted">{t('动图 FPS', 'Animation FPS')}</span>
                      <input
                        type="number"
                        min={1}
                        max={60}
                        className="ui-input w-full"
                        value={customOptions.animatedFps ?? ''}
                        onChange={(e) => setCustomNumber('animatedFps', e.target.value, 1, 60)}
                      />
                    </label>
                  )}
                  {showCustomWebpQuality && (
                    <>
                      <label>
                        <span className="mb-1 block text-[11px] text-text-muted">{t('WebP 质量', 'WebP quality')}</span>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          className="ui-input w-full"
                          value={customOptions.webpQuality ?? ''}
                          onChange={(e) => setCustomNumber('webpQuality', e.target.value, 0, 100)}
                        />
                      </label>
                      <label>
                        <span className="mb-1 block text-[11px] text-text-muted">{t('WebP 压缩级别', 'WebP compression')}</span>
                        <input
                          type="number"
                          min={0}
                          max={6}
                          className="ui-input w-full"
                          value={customOptions.webpCompressionLevel ?? ''}
                          onChange={(e) =>
                            setCustomNumber('webpCompressionLevel', e.target.value, 0, 6)
                          }
                        />
                      </label>
                    </>
                  )}
                  {showCustomGifOptions && (
                    <>
                      <label>
                        <span className="mb-1 block text-[11px] text-text-muted">{t('GIF 色彩数', 'GIF colors')}</span>
                        <input
                          type="number"
                          min={4}
                          max={256}
                          className="ui-input w-full"
                          value={customOptions.gifColors ?? ''}
                          onChange={(e) => setCustomNumber('gifColors', e.target.value, 4, 256)}
                        />
                      </label>
                      <label>
                        <span className="mb-1 block text-[11px] text-text-muted">{t('GIF 抖动', 'GIF dithering')}</span>
                        <select
                          className="ui-input w-full"
                          value={customOptions.gifDither ?? 'sierra2_4a'}
                          onChange={(e) =>
                            setCustomOptions((prev) => ({ ...prev, gifDither: e.target.value as GifDither }))
                          }
                        >
                          <option value="sierra2_4a">{t('Sierra（细腻）', 'Sierra (fine)')}</option>
                          <option value="floyd_steinberg">Floyd–Steinberg</option>
                          <option value="bayer">{t('Bayer（体积优先）', 'Bayer (smaller file)')}</option>
                        </select>
                      </label>
                    </>
                  )}
                  {showCustomLosslessAudioOptions && (
                    <>
                      <label>
                        <span className="mb-1 block text-[11px] text-text-muted">{t('最高采样率 Hz', 'Max sample rate Hz')}</span>
                        <input
                          type="number"
                          min={8000}
                          max={192000}
                          step={50}
                          className="ui-input w-full"
                          value={customOptions.audioSampleRate ?? ''}
                          onChange={(e) => setCustomNumber('audioSampleRate', e.target.value, 8000, 192000)}
                        />
                      </label>
                      <label>
                        <span className="mb-1 block text-[11px] text-text-muted">{t('音频位深', 'Audio bit depth')}</span>
                        <select
                          className="ui-input w-full"
                          value={
                            format === 'flac'
                              ? Math.min(24, customOptions.pcmBitDepth ?? 16)
                              : customOptions.pcmBitDepth ?? 16
                          }
                          onChange={(e) =>
                            setCustomOptions((prev) => ({
                              ...prev,
                              pcmBitDepth: Number(e.target.value) as PcmBitDepth
                            }))
                          }
                        >
                          <option value={16}>16-bit</option>
                          <option value={24}>24-bit</option>
                          {format === 'wav' && <option value={32}>32-bit</option>}
                        </select>
                      </label>
                    </>
                  )}
                  {quality === 'custom' && format === 'flac' && (
                    <label>
                      <span className="mb-1 block text-[11px] text-text-muted">{t('FLAC 压缩级别', 'FLAC compression')}</span>
                      <input
                        type="number"
                        min={0}
                        max={12}
                        className="ui-input w-full"
                        value={customOptions.flacCompressionLevel ?? ''}
                        onChange={(e) => setCustomNumber('flacCompressionLevel', e.target.value, 0, 12)}
                      />
                    </label>
                  )}
                </div>
              )}
            </Field>}

            {isAnimatedImageFormat(format) && (
              <div className="space-y-3">
                <div className="flex items-start gap-2.5 rounded-sm bg-warning/10 px-3 py-2.5 ring-1 ring-inset ring-warning/30">
                  <AlertTriangle aria-hidden size={15} strokeWidth={1.75} className="mt-0.5 shrink-0 text-warning" />
                  <p className="text-xs leading-relaxed text-text-secondary">
                    <span className="font-semibold text-text-primary">{t('适合短动图。', 'Best for short animations. ')}</span>
                    {t(
                      '较长内容建议使用 MP4 或 WebM；降低分辨率或帧率可显著减少内存占用。',
                      'For longer content use MP4 or WebM; a lower resolution or frame rate reduces memory use.'
                    )}
                  </p>
                </div>
                <Field label={t('动图循环', 'Animation loop')}>
                  <ToggleGroup<GifLoopMode>
                    label={t('动图循环', 'Animation loop')}
                    size="md"
                    className="max-w-xs"
                    value={gifLoop}
                    onChange={setGifLoop}
                    options={[
                      { value: 'infinite', label: t('无限循环', 'Loop forever') },
                      { value: 'once', label: t('仅播放一次', 'Play once') }
                    ]}
                  />
                </Field>
              </div>
            )}
          </div>

          <div className="-mx-5 -mb-5 flex items-center justify-between gap-3 rounded-b-xl border-t border-border-subtle bg-panel-muted/40 px-5 py-3">
            <p className="min-w-0 truncate text-xs text-text-muted" aria-live="polite">{summary}</p>
            <div className="flex shrink-0 gap-2">
              <Button onClick={handleClose}>{t('取消', 'Cancel')}</Button>
              <Button onClick={handleExport} variant="primary" disabled={!canStartExport} leadingIcon={<Download aria-hidden size={14} strokeWidth={1.75} />}>
                {t('开始导出', 'Start export')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {(exporting || step === 'running') && (
        <div>
          <div className="flex items-end justify-between">
            <span className="text-xs font-medium text-text-secondary">{exportMode === 'batch' && batchNumber > 0 && `${batchNumber}/${rows.length} · `}{t('正在导出，请保持窗口打开', 'Exporting — keep this window open')}</span>
            <span className="text-[28px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-text-primary">{progressPercentText}</span>
          </div>
            {pipeline && (
              <div className="space-y-1 rounded-md border border-border px-3 py-2 text-xs text-text-secondary" role="status">
                <p>{exportProgress?.starting ? t('正在启动编码器', 'Starting encoder') : t('当前编码器', 'Current encoder')}
                  {' · '}{HARDWARE_ENCODER_NAMES[pipeline.encoder] ?? t('CPU 软件编码', 'CPU software encoding')}
                  {' · '}<strong className="text-text-primary">{pipeline.encoder}</strong>
                </p>
                {pipeline.decoder !== 'none' && <p>
                  {t('视频解码', 'Video decoding')}{' · '}{pipeline.decoder === 'software' ? 'CPU' : pipeline.decoder.toUpperCase()}
                  {'　'}{t('画面滤镜', 'Video filters')}{' · '}{pipeline.pixelFilters ? 'CPU' : t('无需像素合成', 'No pixel compositing')}
                </p>}
                {pipeline.reason && <p>{pipelineNote(pipeline.reason)}</p>}
              </div>
            )}
          <ProgressBar value={exportProgress?.percent ?? 0} className="mt-3 h-2" />
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <Stat label={t('处理速度（相对实时）', 'Processing speed (vs. real time)')} value={progressSpeedText} />
            <Stat label={t('预计剩余', 'Time remaining')} value={progressEtaText} />
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-text-muted">{t('1.0x 代表与实时处理速度相当，数值越大导出越快。', '1.0x matches real-time processing; higher values export faster.')}</p>
          <div className="mt-4 flex justify-end">
            <Button onClick={handleClose} variant="danger">
              {t('取消导出', 'Cancel export')}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}

export default ExportDialog
