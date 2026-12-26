// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { makeMediaFixture, fixtureClip } from '../test/media-fixture'
import { analyzeLoudness, detectScenes, detectSilence, extractFrames, mapMediaIntervalToTimeline, mapMediaTimeToTimeline } from './media-analysis'
import { clearMediaCaches, enforceCachePolicies, getCacheStats } from './cache-manager'

let directory: string
let file: string
vi.mock('electron', () => ({ app: { getPath: () => directory } }))

beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'zclip-analysis-'))
  file = makeMediaFixture(directory)
})
afterAll(async () => { await fs.rm(directory, { recursive: true, force: true }) })

it('maps media points and intersects intervals with both trim boundaries before applying speed', () => {
  const clip = fixtureClip(file)
  expect(mapMediaTimeToTimeline(0.1, clip)).toBeNull()
  expect(mapMediaTimeToTimeline(2.6, clip)).toBeNull()
  expect(mapMediaTimeToTimeline(1.5, clip)).toBe(10.5)
  expect(mapMediaIntervalToTimeline(2.8, 3, clip)).toBeNull()
  expect(mapMediaIntervalToTimeline(0, 3, clip)).toEqual({
    mediaStart: 0.5, mediaEnd: 2.5, timelineStart: 10, timelineEnd: 11, duration: 2 })
})

it('detects the quiet interval and both speech intervals, with padding and timeline mapping', async () => {
  const clip = fixtureClip(file)
  const options = { clip, minDuration: 0.3, padding: 0.1 }
  const result = await detectSilence(file, options)
  expect(result.cached).toBe(false)
  expect(result.silences).toHaveLength(1)
  expect(result.speechSegments).toHaveLength(2)
  const [quiet] = result.silences
  expect(quiet.mediaStart).toBeCloseTo(1.1, 1)
  expect(quiet.mediaEnd).toBeCloseTo(1.9, 1)
  expect(quiet.timelineStart).toBeCloseTo(10.3, 1)
  expect(quiet.timelineEnd).toBeCloseTo(10.7, 1)
  expect(result.speechSegments[0].mediaEnd).toBe(quiet.mediaStart)
  expect(result.speechSegments[1].mediaStart).toBe(quiet.mediaEnd)
  expect(result.totalSilenceDuration + result.speechSegments.reduce((n, s) => n + s.duration, 0)).toBeCloseTo(2)
  const moved = await detectSilence(file, { ...options, clip: { ...clip, startTime: 20 } })
  expect(moved.cached).toBe(true)
  expect(moved.silences[0].timelineStart).toBeCloseTo(20.3, 1)
})

it('parses the final loudness summary and clamps recommended gain', async () => {
  const result = await analyzeLoudness(file)
  expect(result.cached).toBe(false)
  expect(result.integratedLufs).toBeGreaterThan(-25)
  expect(result.integratedLufs).toBeLessThan(-20)
  expect(result.truePeakDbtp).toBeCloseTo(-18.1, 1)
  expect(result.loudnessRangeLu).toBeGreaterThanOrEqual(0)
  expect(result.recommendedVolumePercent).toBe(Math.round(100 * 10 ** ((-14 - result.integratedLufs) / 20)))
  expect(await analyzeLoudness(file, { targetLufs: 0 })).toMatchObject({ cached: true, recommendedVolumePercent: 400 })
  expect(await analyzeLoudness(file, { targetLufs: -65 })).toMatchObject({ cached: true, recommendedVolumePercent: 10 })
})

it('reads the scdet score and cut time using a normalized threshold', async () => {
  const clip = fixtureClip(file)
  const result = await detectScenes(file, { clip })
  expect(result.scenes).toHaveLength(1)
  expect(result.scenes[0]).toMatchObject({ mediaTime: 1.5, timelineTime: 10.5 })
  expect(result.scenes[0].score).toBeGreaterThan(0.8)
  expect((await detectScenes(file, { clip })).cached).toBe(true)
  expect((await detectScenes(file, { clip, threshold: 0.95 })).scenes).toEqual([])
})

it('caches actual JPEGs, reports encoded dimensions and remaps cached frames after a clip move', async () => {
  const clip = fixtureClip(file)
  const options = { clip, timestamps: [0.6, 1.5, 2.3], width: 10 }
  const result = await extractFrames(file, { ...options, includeBase64: true })
  expect(result.cached).toBe(false)
  expect(result.frames).toHaveLength(3)
  for (const frame of result.frames) {
    const bytes = await fs.readFile(frame.filePath)
    expect(bytes.readUInt16BE(0)).toBe(0xffd8)
    expect(bytes.toString('base64')).toBe(frame.base64)
    expect(frame).toMatchObject({ width: 160, height: 96, mimeType: 'image/jpeg' })
  }
  const again = await extractFrames(file, { ...options, clip: { ...clip, startTime: 0 } })
  expect(again.cached).toBe(true)
  expect(again.frames[1]).toMatchObject({ timelineTime: 0.5, filePath: result.frames[1].filePath })
  expect(again.frames[1].base64).toBeUndefined()
  const defaults = await extractFrames(file)
  expect(defaults.frames).toHaveLength(4)
  expect(defaults.frames[0].width).toBe(480)
  const copy = path.join(directory, 'copy.mkv')
  await fs.copyFile(file, copy)
  expect((await extractFrames(copy, { count: 1 })).cached).toBe(false)
  const future = new Date(Date.now() + 10000)
  await fs.utimes(copy, future, future)
  expect((await extractFrames(copy, { count: 1 })).cached).toBe(false)
})

it('honors cancellation and participates in age eviction and cache clearing', async () => {
  await expect(detectScenes(file, { signal: AbortSignal.abort() })).rejects.toThrow()
  const [{ filePath }] = (await extractFrames(file)).frames
  expect((await getCacheStats()).bytes).toBeGreaterThan(0)
  await fs.utimes(filePath, new Date(0), new Date(0))
  await enforceCachePolicies()
  await expect(fs.stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' })
  await clearMediaCaches()
  expect(await getCacheStats()).toEqual({ files: 0, bytes: 0 })
})
