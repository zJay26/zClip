import { activePrivacy, privacyRadius } from '../../shared/privacy'
import type { MediaOperation } from '../../shared/types'

/** Ingest only validated numbers. Round the mask outwards to cover edge pixels,
 * including for odd-sized sources and rectangles near the bottom-right edge. */
export function privacyFilter(ops: MediaOperation[], index: number): string | null {
  const mask = activePrivacy(ops)
  if (!mask) return null
  const radius = privacyRadius(mask.strength)
  const effect = mask.mode === 'blur' ? `gblur=sigma=${radius / 2}:steps=2:planes=15` : `pixelize=w=${radius}:h=${radius}:planes=15`
  const x = `floor(iw*${mask.x}/100)`, y = `floor(ih*${mask.y}/100)`
  const width = `ceil(iw*${mask.x + mask.width}/100)-${x}`
  const height = `ceil(ih*${mask.y + mask.height}/100)-${y}`
  // Planar RGB avoids chroma rounding in crops and overlay coordinates.
  // Clear the original region first so translucent artwork cannot reveal
  // unfiltered pixels underneath, or become more opaque after compositing.
  return `format=gbrap,split=2[base${index}p][sample${index}p];` +
    `[sample${index}p]crop=w='${width}':h='${height}':x='${x}':y='${y}':exact=1,${effect}[mask${index}p];` +
    `[base${index}p]drawbox=x='${x}':y='${y}':w='${width}':h='${height}':color=black@0:t=fill:replace=1[cut${index}p];` +
    `[cut${index}p][mask${index}p]overlay=x='${x.replace('iw','main_w')}':y='${y.replace('ih','main_h')}':format=auto`
}
