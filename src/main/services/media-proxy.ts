// ============================================================
// MediaProxy — 生成可播放代理文件（仅用于预览）
// ============================================================

import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import type { MediaInfo } from '../../shared/types'
import { runMediaJob } from './media-job-manager'
import { ensureCacheFile } from './cache-manager'

const SUPPORTED_VIDEO_CODECS = new Set([
  'h264',
  'avc1',
  'vp8',
  'vp9',
  'av1'
])

const SUPPORTED_VIDEO_CONTAINERS = new Set([
  'mov',
  'mp4',
  'm4v',
  'webm'
])

const SUPPORTED_PIXEL_FORMATS = new Set([
  'yuv420p',
  'yuvj420p',
  'nv12',
  'p010le',
  'yuv420p10le'
])
const SUPPORTED_AUDIO_CODECS = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le'])
function hashKey(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex')
}

function needsProxy(filePath: string, info: MediaInfo): boolean {
  if (!info.hasVideo && !info.hasAudio) return false
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.mkv' || ext === '.wma' || ext === '.ac3' || ext === '.eac3' || ext === '.alac') return true
  if (!info.hasVideo) return !SUPPORTED_AUDIO_CODECS.has((info.audioCodec || '').toLowerCase())
  const codec = (info.videoCodec || '').toLowerCase()
  const pix = (info.pixelFormat || '').toLowerCase()
  const container = (info.containerFormat || '').toLowerCase()
  const containerNames = container.split(',').map((x) => x.trim()).filter(Boolean)
  const hasSupportedContainer = containerNames.some((name) => SUPPORTED_VIDEO_CONTAINERS.has(name))
  if (codec && !SUPPORTED_VIDEO_CODECS.has(codec)) return true
  if (containerNames.length > 0 && !hasSupportedContainer) return true
  if (!pix) return true
  if (!SUPPORTED_PIXEL_FORMATS.has(pix)) return true
  if (info.hasAudio && !SUPPORTED_AUDIO_CODECS.has((info.audioCodec || '').toLowerCase())) return true
  return false
}

export async function ensurePlaybackPath(
  filePath: string,
  info: MediaInfo
): Promise<{ playbackPath: string; isProxy: boolean }> {
  if (!needsProxy(filePath, info)) {
    return { playbackPath: filePath, isProxy: false }
  }

  const stat = await fs.promises.stat(filePath)
  const cacheDir = path.join(app.getPath('userData'), 'proxy-cache')

  const key = hashKey(
    JSON.stringify({
      filePath,
      size: stat.size,
      mtime: stat.mtimeMs,
      container: info.containerFormat,
      codec: info.videoCodec,
      pix: info.pixelFormat
    })
  )
  const proxyPath = path.join(cacheDir, `${key}${info.hasVideo ? '.mp4' : '.m4a'}`)

  await ensureCacheFile(proxyPath, async (tempPath) => {
    const args = info.hasVideo
      ? [
          '-y', '-i', filePath,
          '-map', '0:v:0?', '-map', '0:a:0?',
          '-vf', `scale=w='min(1920,iw)':h='min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,fps=${Math.min(60, Math.max(1, info.fps || 30)).toFixed(3)}`,
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '23',
          '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', tempPath
        ]
      : [
          '-y', '-i', filePath, '-vn', '-map', '0:a:0',
          '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', tempPath
        ]
    await runMediaJob(`proxy:${proxyPath}`, args)
  })
  return { playbackPath: proxyPath, isProxy: true }
}
