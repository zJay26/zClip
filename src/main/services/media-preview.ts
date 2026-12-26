// ============================================================
// MediaPreview — 生成时间轴预览（视频缩略帧条 + 音频波形）
// ============================================================

import { app } from 'electron'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { getMediaInfo } from './media-engine'
import { runMediaJob } from './media-job-manager'
import { ensureCacheFile } from './cache-manager'

import type { TimelinePreviewOptions, TimelinePreviewResult } from '../../shared/types'

function hashKey(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex')
}

export async function getTimelinePreviews(
  filePath: string,
  { video, audio }: TimelinePreviewOptions
): Promise<TimelinePreviewResult> {
  const mediaInfo = await getMediaInfo(filePath)
  const cacheDir = path.join(app.getPath('userData'), 'preview-cache')

  const stat = await fs.promises.stat(filePath)
  const baseKey = hashKey(
    JSON.stringify({
      cacheVersion: 'v3',
      filePath,
      size: stat.size,
      mtime: stat.mtimeMs,
      video, audio
    })
  )

  const result: TimelinePreviewResult = {}

  if (mediaInfo.hasVideo && video) {
    const videoPath = path.join(cacheDir, `${baseKey}-strip.png`)
    await ensureCacheFile(videoPath, async (tempPath) => {
      const frames = video.frames
      const durationMs = Math.max(1, Math.round(mediaInfo.duration * 1000))
      const filter = mediaInfo.isImage
        ? `scale=384:${video.height}:force_original_aspect_ratio=decrease:flags=lanczos,loop=loop=${frames - 1}:size=1,tile=${frames}x1`
        : [
        `fps=${frames * 1000}/${durationMs}`,
        `scale=-1:${video.height}:flags=lanczos`,
        `tile=${frames}x1`
      ].join(',')
      const args = ['-y', ...(mediaInfo.isImage ? ['-f', 'image2', '-pattern_type', 'none'] : []), '-i', filePath, '-vf', filter, '-frames:v', '1', tempPath]
      await runMediaJob(`preview:${videoPath}`, args)
    })
    result.videoStripPath = videoPath
  }

  if (mediaInfo.hasAudio && audio) {
    const audioPath = path.join(cacheDir, `${baseKey}-wave.png`)
    await ensureCacheFile(audioPath, async (tempPath) => {
      const filter = `[0:a]showwavespic=s=${audio.width}x${audio.height}:colors=#ffffff@0.6,format=rgba`
      const args = ['-y', '-i', filePath, '-vn', '-filter_complex', filter, '-frames:v', '1', tempPath]
      await runMediaJob(`preview:${audioPath}`, args)
    })
    result.audioWaveformPath = audioPath
  }

  return result
}
