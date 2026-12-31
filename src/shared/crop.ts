import type { CropParams, MediaOperation } from './types'

export type Size = Pick<CropParams, 'width' | 'height'>
export type CropHandle = 'move' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw'

export function activeCrop(ops?: readonly MediaOperation[]): CropParams | undefined {
  return ops?.find(op => op.enabled && op.type === 'crop')?.params as CropParams | undefined
}

export function fullFrame({ width, height }: Size): CropParams {
  return { x: 0, y: 0, width, height }
}

export function cropFits({ x, y, width, height }: CropParams, source: Size): boolean {
  return [x, y, width, height].every(Number.isSafeInteger) && x >= 0 && y >= 0 &&
    width > 0 && height > 0 && x + width <= source.width && y + height <= source.height
}

export function cropCanvas(rect: Size): Size {
  // Match the project's bounds and even dimensions used by the video encoders.
  const even = (n: number) => Math.max(16, Math.min(16384, Math.ceil(n / 2) * 2))
  return { width: even(rect.width), height: even(rect.height) }
}

const bound = (v: number, max: number, min = 0) => Math.min(max, Math.max(min, Math.round(v)))

function fitRatio(maxW: number, maxH: number, ratio: number, requestedW: number): Size {
  const limit = Math.min(maxW, maxH * ratio)
  const ideal = Math.min(limit, Math.max(Math.max(1, ratio), requestedW))
  return { width: bound(ideal, maxW, 1), height: bound(ideal / ratio, maxH, 1) }
}

export function presetCrop(source: Size, ratio: number): CropParams {
  const { width, height } = fitRatio(source.width, source.height, ratio, source.width)
  return { x: Math.floor((source.width - width) / 2), y: Math.floor((source.height - height) / 2), width, height }
}

/** All deltas are measured from the initial pointer, never a rounded intermediate rectangle. */
export function dragCrop(start: CropParams, source: Size, handle: CropHandle, dx: number, dy: number, ratio?: number): CropParams {
  if (handle === 'move') return {
    ...start, x: bound(start.x + dx, source.width - start.width), y: bound(start.y + dy, source.height - start.height)
  }
  const horizontal = handle.includes('w') ? -1 : handle.includes('e') ? 1 : 0
  const vertical = handle.includes('n') ? -1 : handle.includes('s') ? 1 : 0
  const anchorX = start.x + start.width * (1 - horizontal) / 2
  const anchorY = start.y + start.height * (1 - vertical) / 2
  const room = (anchor: number, axis: number, size: number) => axis < 0 ? anchor : axis > 0 ? size - anchor
    : 2 * Math.min(anchor, size - anchor)
  const maxW = room(anchorX, horizontal, source.width)
  const maxH = room(anchorY, vertical, source.height)
  const w = start.width + horizontal * dx
  const h = start.height + vertical * dy
  // A single edge keeps the opposite edge fixed and expands around its midpoint.
  // Project corner motion onto the constrained diagonal.
  const { width, height } = ratio
    ? fitRatio(maxW, maxH, ratio, !horizontal ? h * ratio : !vertical ? w : (w + h / ratio) / (1 + 1 / ratio ** 2))
    : { width: bound(w, maxW, 1), height: bound(h, maxH, 1) }
  return {
    x: bound(anchorX - width * (1 - horizontal) / 2, source.width - width),
    y: bound(anchorY - height * (1 - vertical) / 2, source.height - height),
    width, height
  }
}

export function editCrop(rect: CropParams, source: Size, key: keyof CropParams, value: number, ratio?: number): CropParams {
  if (key === 'x' || key === 'y') return dragCrop(rect, source, 'move', key === 'x' ? value - rect.x : 0, key === 'y' ? value - rect.y : 0)
  const size = ratio ? fitRatio(source.width, source.height, ratio, key === 'width' ? value : value * ratio)
    : { width: rect.width, height: rect.height, [key]: bound(value, source[key], 1) }
  return { ...size, x: Math.min(rect.x, source.width - size.width), y: Math.min(rect.y, source.height - size.height) }
}
