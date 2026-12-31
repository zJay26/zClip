import { activeCrop, cropFits, type Size } from '../../shared/crop'
import type { MediaOperation } from '../../shared/types'

/** Apply after source-space redaction, before fit, rotation and composition. */
export function cropFilter(operations: MediaOperation[], source: Size): string | null {
  const rect = activeCrop(operations)
  if (!rect) return null
  if (!cropFits(rect, source)) throw new Error('裁切范围超出素材尺寸')
  const { x, y, width, height } = rect
  // Avoid shifting subsampled chroma at odd coordinates. Preserve image alpha.
  const format = (x | y | width | height) & 1 ? 'format=gbrap,' : ''
  return format + `crop=w=${width}:h=${height}:x=${x}:y=${y}:exact=1`
}
