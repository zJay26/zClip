import { app } from 'electron'
import crypto from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import { runMediaJob } from './media-job-manager'
import { ensureCacheFile } from './cache-manager'

export async function ensurePitchedAudioPath(filePath: string, pitchPercent: number): Promise<string> {
  const ratio = Math.max(0.25, Math.min(4, pitchPercent / 100))
  if (Math.abs(ratio - 1) < 0.0001) return filePath
  const stat = await fs.stat(filePath)
  const key = crypto.createHash('sha256').update(JSON.stringify({
    version: 1,
    filePath,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    ratio: Math.round(ratio * 10_000) / 10_000
  })).digest('hex')
  const directory = path.join(app.getPath('userData'), 'proxy-cache')
  const outputPath = path.join(directory, `${key}-pitch.m4a`)
  await ensureCacheFile(outputPath, async (tempPath) => {
    await runMediaJob(`proxy:${outputPath}`, [
      '-y', '-i', filePath, '-vn', '-map', '0:a:0',
      '-af', `rubberband=pitch=${ratio.toFixed(6)}`,
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', tempPath
    ])
  })
  return outputPath
}
