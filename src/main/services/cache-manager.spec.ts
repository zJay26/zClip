// @vitest-environment node
import { afterEach, describe, expect, test, vi } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const cache = vi.hoisted(() => ({ directory: '' }))
vi.mock('electron', () => ({ app: { getPath: () => cache.directory } }))

import { clearMediaCaches, enforceCachePolicies, ensureCacheFile, getCacheEvictionPaths } from './cache-manager'
import { getTimelinePreviews } from './media-preview'
import { ffmpegPath } from './ffmpeg'

afterEach(async () => {
  if (cache.directory) await rm(cache.directory, { recursive: true, force: true })
  cache.directory = ''
})

describe('cache eviction policy', () => {
  test('shares concurrent writes and leaves active output intact during eviction', async () => {
    cache.directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-cache-'))
    const target = path.join(cache.directory, 'proxy-cache', 'result.mp4')
    const generate = vi.fn(async (temp: string) => {
      await writeFile(temp, 'frames')
      await enforceCachePolicies()
      expect(await readFile(temp, 'utf8')).toBe('frames')
    })
    await Promise.all([ensureCacheFile(target, generate), ensureCacheFile(target, generate)])
    await ensureCacheFile(target, generate)
    expect(generate).toHaveBeenCalledTimes(1)
    expect(await readdir(path.dirname(target))).toEqual(['result.mp4'])
  })

  test('discards partial output and lets failed cache generation be retried', async () => {
    cache.directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-cache-'))
    const target = path.join(cache.directory, 'preview-cache', 'strip.png')
    await expect(ensureCacheFile(target, async (temp) => {
      await writeFile(temp, 'partial')
      throw new Error('interrupted')
    })).rejects.toThrow('interrupted')
    expect(await readdir(path.dirname(target))).toEqual([])
    await ensureCacheFile(target, (temp) => writeFile(temp, 'complete'))
    expect(await readFile(target, 'utf8')).toBe('complete')
  })

  test('clearing overlaps safely with a pending writer and a request to rebuild the same file', async () => {
    cache.directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-clear-'))
    const target = path.join(cache.directory, 'proxy-cache', 'result.mp4')
    let started!: () => void
    const writing = new Promise<void>((resolve) => { started = resolve })
    let finish!: () => void
    const release = new Promise<void>((resolve) => { finish = resolve })
    const old = ensureCacheFile(target, async (temp) => {
      await writeFile(temp, 'old')
      started()
      await release
    })
    await writing
    const clearing = clearMediaCaches()
    const rebuild = ensureCacheFile(target, (temp) => writeFile(temp, 'new'))
    finish()
    await Promise.all([old, clearing, rebuild])
    expect(await readFile(target, 'utf8')).toBe('new')
    expect(await readdir(path.dirname(target))).toEqual(['result.mp4'])
  })

  test('renders a filled filmstrip and waveform for a subsecond source', async () => {
    cache.directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-preview-'))
    const source = path.join(cache.directory, 'short.mp4')
    const generated = spawnSync(ffmpegPath, ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=32x16:r=25:d=0.2',
      '-f', 'lavfi', '-i', 'sine=duration=0.2', '-c:v', 'libx264', '-c:a', 'aac', source],
    { windowsHide: true, timeout: 15_000 })
    expect(generated.status, generated.stderr?.toString()).toBe(0)
    const preview = await getTimelinePreviews(source, { video: { frames: 6, height: 16 }, audio: { width: 96, height: 24 } })
    const frame = spawnSync(ffmpegPath, ['-v', 'error', '-i', preview.videoStripPath!, '-frames:v', '1',
      '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { windowsHide: true, timeout: 15_000 })
    expect(frame.status, frame.stderr?.toString()).toBe(0)
    expect(frame.stdout).toHaveLength(6 * 32 * 16)
    expect(frame.stdout.every((value) => value > 200)).toBe(true)
    expect((await readFile(preview.audioWaveformPath!)).subarray(1, 4).toString()).toBe('PNG')
  })

  test('does not charge deleted temporary files against the retained budget', () => {
    const now = 10_000
    const evicted = getCacheEvictionPaths([
      { filePath: 'C:\\cache\\render.tmp.mp4', size: 9, mtimeMs: 9_900 },
      { filePath: 'C:\\cache\\preview.png', size: 2, mtimeMs: 9_800 }
    ], { maxBytes: 10, maxAgeMs: 5_000 }, now)

    expect(evicted).toEqual(['C:\\cache\\render.tmp.mp4'])
  })

  test('keeps newest valid files within the byte budget', () => {
    const now = 10_000
    const evicted = getCacheEvictionPaths([
      { filePath: 'new.bin', size: 6, mtimeMs: 9_900 },
      { filePath: 'middle.bin', size: 4, mtimeMs: 9_800 },
      { filePath: 'old.bin', size: 2, mtimeMs: 9_700 }
    ], { maxBytes: 10, maxAgeMs: 5_000 }, now)

    expect(evicted).toEqual(['old.bin'])
  })
})
