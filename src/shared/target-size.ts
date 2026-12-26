import type { ExportFormat, ExportOptions } from './types'

export const supportsTargetSize = (format: ExportFormat) => ['mp4', 'mov', 'mkv', 'webm'].includes(format)

export function targetRates(sizeMB: number, seconds: number, hasAudio: boolean) {
  if (!Number.isFinite(sizeMB) || sizeMB < 0.1 || sizeMB > 100000 ||
      !Number.isFinite(seconds) || seconds <= 0) throw new Error('目标大小或导出时长无效')
  // Leave room for container headers, the sample table, subtitle packets and rate-control variance.
  const total = Math.floor((sizeMB * 1e6 - 8192) * 0.92 * 8 / seconds / 1000)
  const audio = hasAudio ? Math.min(192, Math.max(48, Math.floor(total * 0.15))) : 0
  if (total - audio < 64) throw new Error('目标文件太小，请提高大小上限或缩短导出时长')
  return { videoBitrateKbps: Math.min(200000, total - audio), audioBitrateKbps: audio || undefined }
}

export function applyTargetSize(options: ExportOptions, duration: number, hasAudio: boolean): ExportOptions {
  if (options.targetSizeMB === undefined) return options
  if (!supportsTargetSize(options.format)) throw new Error('该格式不支持目标大小')
  return { ...options, quality: 'custom', customOptions: {
    ...options.customOptions, ...targetRates(options.targetSizeMB, duration, hasAudio)
  } }
}

/** Re-encode a complete file at a smaller bitrate. Never truncate a successful partial file. */
export function retryTargetSize(args: string[], actual: number, limit: number): string[] | null {
  const index = args.lastIndexOf('-b:v')
  if (index < 0 || !(actual > limit && limit > 0)) return null
  const value = args[index + 1]?.match(/^(\d+)k$/)
  if (!value || Number(value[1]) <= 64) return null
  const next = args.slice()
  next[index + 1] = Math.max(64, Math.floor(Number(value[1]) * limit / actual * 0.83)) + 'k'
  return next
}
