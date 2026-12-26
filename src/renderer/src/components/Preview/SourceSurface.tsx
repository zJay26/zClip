import React, { useLayoutEffect, useRef } from 'react'
import type { PrivacyParams, TimelineClip } from '@shared/types'
import { privacyRadius, privacyRect } from '@shared/privacy'
import { toMediaUrl } from '../../lib/utils'

type Frame = HTMLVideoElement | HTMLImageElement

function paint(canvas: HTMLCanvasElement, source: Frame, scratch: HTMLCanvasElement,
  mask: PrivacyParams, sourceWidth: number) {
  const isVideo = source instanceof HTMLVideoElement
  const width = isVideo ? source.videoWidth : source.naturalWidth
  const height = isVideo ? source.videoHeight : source.naturalHeight
  if (!width || !height || (isVideo && source.readyState < 2)) return
  const context = canvas.getContext('2d')
  const region = scratch.getContext('2d')
  if (!context || !region) return
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
  const bounds = privacyRect(mask, width, height)
  const size = Math.max(1, privacyRadius(mask.strength) * width / sourceWidth)
  const { x, y, width: w, height: h } = bounds
  const pad = mask.mode === 'blur' ? Math.ceil(1.5 * size) : 0
  const smallW = pad ? w + pad * 2 : Math.ceil(w / size)
  const smallH = pad ? h + pad * 2 : Math.ceil(h / size)
  if (scratch.width !== smallW) scratch.width = smallW
  if (scratch.height !== smallH) scratch.height = smallH
  region.clearRect(0, 0, smallW, smallH)
  region.imageSmoothingQuality = 'high'
  if (pad) {
    // Extend the edge texels before blurring to avoid black borders or a
    // transparent seam. The blur must not sample pixels outside the mask.
    const slices = (origin: number, length: number) => [
      [origin, 1, 0, pad], [origin, length, pad, length], [origin + length - 1, 1, length + pad, pad]
    ]
    for (const [sx, sw, dx, dw] of slices(x, w)) {
      for (const [sy, sh, dy, dh] of slices(y, h)) {
        region.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh)
      }
    }
  } else {
    region.drawImage(source, x, y, w, h, 0, 0, smallW, smallH)
  }
  context.clearRect(0, 0, width, height)
  context.drawImage(source, 0, 0)
  context.save()
  context.beginPath()
  context.rect(x, y, w, h)
  context.clip()
  context.clearRect(x, y, w, h)
  context.imageSmoothingEnabled = false
  if (pad) {
    context.filter = `blur(${size / 2}px)`
    context.drawImage(scratch, x - pad, y - pad)
  } else {
    context.drawImage(scratch, x, y, w, h)
  }
  context.restore()
}

/** Reuse the live decoder. Never paint an unfiltered frame under the masked canvas. */
export default function SourceSurface({ clip, mask, video, style }: {
  clip: TimelineClip
  mask?: PrivacyParams
  video: React.RefObject<HTMLVideoElement>
  style: React.CSSProperties
}) {
  const image = useRef<HTMLImageElement>(null)
  const output = useRef<HTMLCanvasElement>(null)
  const still = clip.mediaInfo.isImage
  useLayoutEffect(() => {
    const source = still ? image.current : video.current
    const canvas = output.current
    if (!source || !canvas || !mask) return
    const scratch = document.createElement('canvas')
    const draw = () => paint(canvas, source, scratch, mask, clip.mediaInfo.width)
    const media = source instanceof HTMLVideoElement ? source : null
    let id: number | undefined
    function update() {
      draw()
      id = media?.requestVideoFrameCallback?.(update)
    }
    source.addEventListener('load', draw)
    source.addEventListener('loadeddata', draw)
    source.addEventListener('seeked', draw)
    source.addEventListener('timeupdate', draw)
    update()
    return () => {
      source.removeEventListener('load', draw)
      source.removeEventListener('loadeddata', draw)
      source.removeEventListener('seeked', draw)
      source.removeEventListener('timeupdate', draw)
      if (id !== undefined) media?.cancelVideoFrameCallback?.(id)
    }
  }, [clip, mask, still, video])
  return <>
    {still && <img ref={image} src={toMediaUrl(clip.filePath)} alt="" draggable={false} data-preview-image={clip.id}
      className="pointer-events-none absolute inset-0" style={mask ? { display: 'none' } : style} />}
    {mask && <canvas key={clip.id} ref={output} aria-hidden="true" data-preview-mask={mask.mode}
      className="pointer-events-none absolute inset-0" style={style} />}
  </>
}
