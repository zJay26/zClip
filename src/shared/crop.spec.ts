// @vitest-environment node
import { expect, it } from 'vitest'
import { cropCanvas, cropFits, dragCrop, editCrop, fullFrame, presetCrop, type CropHandle } from './crop'
import { isMediaOperation } from './project-validation'

const source = { width: 1920, height: 1080 }
const initial = { x: 100, y: 80, width: 320, height: 180 }
const handles: CropHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'move']

it.each(handles)('positions the %s handle from a fixed initial rectangle', handle => {
  const rect = dragCrop(initial, source, handle, 19, 31)
  expect(rect.x).toBe(100 + (handle.includes('w') || handle === 'move' ? 19 : 0))
  expect(rect.y).toBe(80 + (handle.includes('n') || handle === 'move' ? 31 : 0))
  expect(rect.x + rect.width).toBe(420 + (handle.includes('e') || handle === 'move' ? 19 : 0))
  expect(rect.y + rect.height).toBe(260 + (handle.includes('s') || handle === 'move' ? 31 : 0))
})

it('keeps the original anchor, follows the ratio, and clamps free drags at the source edges', () => {
  expect(dragCrop(initial, source, 'nw', -160, -90, 16/9)).toEqual({ x: 0, y: 24, width: 420, height: 236 })
  expect(dragCrop(initial, source, 's', 0, 45, 16/9)).toEqual({ x: 60, y: 80, width: 400, height: 225 })
  expect(dragCrop(initial, source, 'move', 9999, -9999)).toEqual({ ...initial, x: 1600, y: 0 })
  expect(dragCrop(initial, source, 'se', -999, -999)).toEqual({ ...initial, width: 1, height: 1 })
})

it('bounds every handle for odd, portrait, tiny and landscape sources', () => {
  for (const src of [source, { width: 999, height: 2001 }, { width: 1, height: 3 }]) {
    for (const ratio of [undefined, 1, 16/9, 9/16, 4/3, 3/4, src.width/src.height]) {
      const start = ratio ? presetCrop(src, ratio) : fullFrame(src)
      for (const handle of handles) for (const dx of [-3000, -11.2, 0, 13.5, 4096]) for (const dy of [-3000, 0, 7.8, 4096]) {
        const rect = dragCrop(start, src, handle, dx, dy, ratio)
        expect(cropFits(rect, src)).toBe(true)
        if (ratio && src.width > 1) expect(Math.abs(rect.width - rect.height * ratio)).toBeLessThanOrEqual(Math.max(1, ratio))
      }
    }
  }
})

it('centers presets, rounds only final pixels and bounds exact edits', () => {
  expect(presetCrop(source, 1)).toEqual({ x: 420, y: 0, width: 1080, height: 1080 })
  expect(presetCrop(source, 9/16)).toEqual({ x: 656, y: 0, width: 608, height: 1080 })
  expect(editCrop(initial, source, 'height', 1080, 16/9)).toEqual(fullFrame(source))
  expect(editCrop(initial, source, 'width', 640, 16/9)).toEqual({ ...initial, width: 640, height: 360 })
  expect(editCrop(initial, source, 'x', 3000).x).toBe(1600)
  expect(cropCanvas({ width: 127, height: 99 })).toEqual({ width: 128, height: 100 })
  expect(cropCanvas({ width: 1, height: 32768 })).toEqual({ width: 16, height: 16384 })
})

it('rejects malformed pixel coordinates at the operation boundary', () => {
  const valid = (params: unknown) => isMediaOperation({ id: 'c', type: 'crop', enabled: true, params })
  expect(valid(initial)).toBe(true)
  for (const patch of [{ x: -1 }, { width: 0 }, { y: 3.5 }, { x: 32767 }, { x: '1' }, { height: NaN }, { height: Infinity }]) {
    expect(valid({ ...initial, ...patch })).toBe(false)
  }
})
