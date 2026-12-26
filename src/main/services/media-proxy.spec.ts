// @vitest-environment node
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { makeMediaFixture } from '../test/media-fixture'
import { getMediaInfo } from './media-engine'
import { ensurePlaybackPath, proxyDimensions } from './media-proxy'
import type { MediaInfo } from '../../shared/types'

let root: string
vi.mock('electron', () => ({ app: { getPath: () => root } }))
vi.mock('./cache-manager', () => ({ touchCacheFile:vi.fn(),scheduleCacheEnforcement:vi.fn() }))
describe('playback proxies', () => {
  const info = {hasVideo:true,hasAudio:true,width:1920,height:1080,videoCodec:'h264',audioCodec:'aac',
    containerFormat:'mp4',pixelFormat:'yuv420p',fps:30} as MediaInfo
  it('does not transcode compatible defaults or stills, respects orientation and high frame rate', () => {
    const vertical = {...info,width:2160,height:3840}
    expect(proxyDimensions('a.mp4',info,'auto')).toBeNull()
    expect(proxyDimensions('a.mp4',vertical,'compatibility')).toBeNull()
    expect(proxyDimensions('a.mp4',vertical,'auto')).toEqual({width:720,height:1280})
    expect(proxyDimensions('a.mp4',vertical,'540p')).toEqual({width:540,height:960})
    expect(proxyDimensions('a.mp4',{...info,fps:120},'auto')).toEqual({width:1280,height:720})
    expect(proxyDimensions('a.png',{...vertical,isImage:true},'540p')).toBeNull()
  })
  it('coalesces requests, reuses cached MP4, and retains full original media', async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(),'zclip-proxy-'))
    try {
      const file = makeMediaFixture(root)
      const original = await fs.readFile(file)
      const media = await getMediaInfo(file)
      const generate = () => ensurePlaybackPath(file, media, '720p')
      const [one,two] = await Promise.all([generate(),generate()])
      expect(one.isProxy).toBe(true)
      expect(two).toEqual(one)
      expect(await generate()).toEqual(one)
      expect(await fs.readdir(path.dirname(one.playbackPath))).toHaveLength(1)
      expect(await getMediaInfo(one.playbackPath)).toMatchObject({videoCodec:'h264',hasAudio:true,width:160,height:96})
      expect((await fs.readFile(file)).equals(original)).toBe(true)
    } finally { await fs.rm(root,{recursive:true,force:true}) }
  },30000)
})
