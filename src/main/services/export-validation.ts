import { isMediaPathAuthorized } from '../security/media-access'
import { assertNonEmptyString } from '../security/ipc-security'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ExportOptions } from '../../shared/types'
import { supportsTargetSize } from '../../shared/target-size'
import { getSoftSubtitleCodec } from '../../shared/subtitle-utils'
import { assertAuthorizedMediaPath } from '../security/media-access'

const EXPORT_FORMATS = new Set(['mp4', 'mov', 'mkv', 'webm', 'gif', 'webp', 'mp3', 'wav', 'flac', 'aac', 'opus'])
const RESOLUTIONS = new Set(['original', '1080p', '720p', '480p'])
const QUALITIES = new Set(['ultra_high', 'high', 'medium', 'low', 'ultra_low', 'custom'])
const H264_PRESETS = new Set(['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'])
const GIF_DITHERS = new Set(['bayer', 'floyd_steinberg', 'sierra2_4a'])
const FORMAT_EXTENSIONS: Record<string, string> = {
  mp4: '.mp4', mov: '.mov', mkv: '.mkv', webm: '.webm', gif: '.gif', webp: '.webp',
  mp3: '.mp3', wav: '.wav', flac: '.flac', aac: '.aac', opus: '.opus'
}

function finite(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

export function validateExportOptions(options: ExportOptions): void {
  if (options.acceleration !== undefined && !['auto','prefer-hardware-decode','software'].includes(options.acceleration)) throw new Error('Invalid acceleration')
  if (options.targetSizeMB !== undefined &&
    (!supportsTargetSize(options.format) || !finite(options.targetSizeMB, 0.1, 100000))) throw new Error('目标大小无效')
  if (!EXPORT_FORMATS.has(options.format) || !RESOLUTIONS.has(options.resolution) || !QUALITIES.has(options.quality)) {
    throw new Error('导出参数无效')
  }
  const expectedExtension = FORMAT_EXTENSIONS[options.format]
  if (options.subtitleMode !== undefined && !['burn_in', 'soft', 'none'].includes(options.subtitleMode)) {
    throw new Error('字幕导出模式无效')
  }
  if (options.subtitleMode === 'soft' && !getSoftSubtitleCodec(options.format)) {
    throw new Error(`${options.format.toUpperCase()} 不支持软字幕轨`)
  }
  if (path.extname(options.outputPath).toLowerCase() !== expectedExtension) {
    throw new Error(`输出文件扩展名必须为 ${expectedExtension}`)
  }
  if (options.range && (
    !finite(options.range.startTime, 0, 60 * 60 * 24 * 365) ||
    !finite(options.range.endTime, 0, 60 * 60 * 24 * 365) ||
    options.range.endTime <= options.range.startTime
  )) throw new Error('导出范围无效')
  if (options.gifLoop !== undefined && options.gifLoop !== 'infinite' && options.gifLoop !== 'once') {
    throw new Error('循环参数无效')
  }
  if (options.projectSettings) {
    const canvas = options.projectSettings.canvas
    if (!canvas || !['source', 'landscape', 'portrait', 'square', 'social', 'custom'].includes(canvas.preset) ||
      !Number.isInteger(canvas.width) || canvas.width < 16 || canvas.width > 16_384 ||
      !Number.isInteger(canvas.height) || canvas.height < 16 || canvas.height > 16_384 ||
      !/^#[0-9a-f]{6}$/i.test(canvas.backgroundColor) ||
      (options.projectSettings.frameRate !== undefined && !finite(options.projectSettings.frameRate, 1, 240))) {
      throw new Error('项目画布参数无效')
    }
  }
  if (options.customOptions) {
    const custom = options.customOptions as Record<string, unknown>
    const allowed = new Set([
      'crf', 'videoBitrateKbps', 'audioBitrateKbps', 'h264Preset', 'vp9CpuUsed',
      'animatedFps', 'webpQuality', 'webpCompressionLevel', 'gifColors', 'gifDither',
      'audioSampleRate', 'pcmBitDepth', 'flacCompressionLevel'
    ])
    if (Object.keys(custom).some((key) => !allowed.has(key))) throw new Error('自定义导出参数无效')
    const ranges: Record<string, [number, number]> = {
      crf: [0, 51],
      videoBitrateKbps: [64, 200_000],
      audioBitrateKbps: [32, 512],
      vp9CpuUsed: [0, 8],
      animatedFps: [1, 60],
      webpQuality: [0, 100],
      webpCompressionLevel: [0, 6],
      gifColors: [4, 256],
      audioSampleRate: [8_000, 192_000],
      flacCompressionLevel: [0, 12]
    }
    for (const [key, value] of Object.entries(custom)) {
      if (key === 'h264Preset') {
        if (typeof value !== 'string' || !H264_PRESETS.has(value)) throw new Error('自定义导出参数无效')
      } else if (key === 'gifDither') {
        if (typeof value !== 'string' || !GIF_DITHERS.has(value)) throw new Error('自定义导出参数无效')
      } else if (key === 'pcmBitDepth') {
        if (value !== 16 && value !== 24 && value !== 32) throw new Error('自定义导出参数无效')
      } else {
        const range = ranges[key]
        if (!range || !finite(value, range[0], range[1])) throw new Error('自定义导出参数无效')
      }
    }
  }
}

export async function authorizeExportSources(paths: string[], outputPath: string, otherPaths: string[] = []): Promise<void> {
  const normalizeKey = (value: string): string => {
    const resolved = path.resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  const outputIdentity = await fs.realpath(outputPath).catch(async () => {
    const parent = await fs.realpath(path.dirname(outputPath)).catch(() => path.resolve(path.dirname(outputPath)))
    return path.join(parent, path.basename(outputPath))
  })
  const normalizedOutput = normalizeKey(outputIdentity)
  const outputStat = await fs.stat(outputPath, { bigint: true }).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!Array.isArray(otherPaths) || otherPaths.length > 10000) throw new Error('Invalid source paths')
  for (const filePath of Array.from(new Set(otherPaths))) {
    assertNonEmptyString(filePath, 'sourcePath')
    if (!isMediaPathAuthorized(filePath)) throw new Error('项目素材路径未授权')
    // An offline, unselected source need not be readable to export this selection.
    const realPath = await fs.realpath(filePath).catch(() => filePath)
    if (normalizeKey(realPath) === normalizedOutput || normalizeKey(filePath) === normalizeKey(outputPath)) {
      throw new Error('输出文件不能覆盖项目中的源素材')
    }
  }
  for (const filePath of Array.from(new Set(paths))) {
    const authorizedPath = await assertAuthorizedMediaPath(filePath)
    const sourceStat = outputStat && await fs.stat(authorizedPath, { bigint: true })
    if (normalizeKey(authorizedPath) === normalizedOutput ||
        (sourceStat && outputStat && sourceStat.dev === outputStat.dev && sourceStat.ino === outputStat.ino)) {
      throw new Error('输出文件不能覆盖项目中的源素材')
    }
  }
}
