// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { authorizeMediaPaths, clearAuthorizedMediaPaths } from '../security/media-access'
import { authorizeExportSources } from './export'

vi.mock('electron', () => ({}))
let directory = ''
afterEach(async () => {
  clearAuthorizedMediaPaths()
  if (directory) await rm(directory, { recursive: true, force: true })
})

it('protects every source path while allowing offline material elsewhere in the project', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'zclip-output-path-'))
  const source = path.join(directory, 'source.mp4')
  const offline = path.join(directory, 'offline.mp4')
  const result = path.join(directory, 'result.mp4')
  await writeFile(source, 'original')
  authorizeMediaPaths([source, offline])
  await expect(authorizeExportSources([source], result, [offline])).resolves.toBeUndefined()
  await expect(authorizeExportSources([source], offline, [offline])).rejects.toThrow('源素材')
  await expect(authorizeExportSources([source], source)).rejects.toThrow('源素材')
})
