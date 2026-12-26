import { describe, expect, it } from 'vitest'
import { applyTargetSize, retryTargetSize, targetRates } from './target-size'
import { validBatchRanges } from './export-batch'
import type { ExportOptions } from './types'

describe('size-constrained export', () => {
  const options: ExportOptions = { outputPath:'test.mp4',format:'mp4',quality:'high',resolution:'720p' }

  it('reserves overhead and audio, keeps custom encoding options and leaves traditional exports alone', () => {
    expect(applyTargetSize(options, 100, true)).toBe(options)
    const custom = { h264Preset:'medium' as const }
    const { videoBitrateKbps, audioBitrateKbps } = targetRates(10, 100, true)
    expect(audioBitrateKbps).toBeGreaterThanOrEqual(48)
    expect((videoBitrateKbps + audioBitrateKbps!) * 100 * 1000 / 8).toBeLessThan(10000000)
    expect(targetRates(10,100,false).videoBitrateKbps).toBe(videoBitrateKbps+audioBitrateKbps!)
    expect(applyTargetSize({...options, customOptions:custom, targetSizeMB:10},100,true))
      .toMatchObject({ quality:'custom',customOptions:{...custom,videoBitrateKbps,audioBitrateKbps} })
    expect(() => applyTargetSize({...options,format:'gif',targetSizeMB:1},10,true)).toThrow()
    for (const size of [Number.NaN, -1, 0.09, 100001, 1]) expect(() => targetRates(size, 3600, true)).toThrow()
  })
  it('reduces only the video rate on retry and never uses a file truncation argument', () => {
    const args = ['-b:v','1000k','-b:a','128k','-t','30']
    expect(retryTargetSize(args,2000,1000)).toEqual(['-b:v','415k','-b:a','128k','-t','30'])
    expect(args[1]).toBe('1000k')
    expect(retryTargetSize(args,1000,1000)).toBeNull()
    expect(retryTargetSize(['-b:v','64k'],2000,1000)).toBeNull()
  })
  it('only accepts 1–100 positive finite ranges within the current timeline', () => {
    const range = { startTime:0,endTime:2 }
    expect(validBatchRanges(Array(100).fill(range),2)).toBe(true)
    for (const ranges of [[],Array(101).fill(range),[{startTime:-1,endTime:1}],
      [{startTime:0,endTime:Infinity}], [{startTime:1,endTime:1}], [{startTime:0,endTime:3}]]) {
      expect(validBatchRanges(ranges,2)).toBe(false)
    }
  })
})
