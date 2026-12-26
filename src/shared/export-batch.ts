import type { ExportOptions, ExportRange, ProjectData } from './types'

export type BatchSettings = Omit<ExportOptions, 'outputPath' | 'range' | 'projectSettings'>
export interface ExportBatchRequest {
  project: ProjectData
  settings: BatchSettings
  ranges: ExportRange[]
}
export interface ExportBatchResult {
  canceled: boolean
  files: { outputPath: string; bytes?: number; error?: string }[]
}

export function validBatchRanges(ranges: ExportRange[], duration: number): boolean {
  return Array.isArray(ranges) && ranges.length > 0 && ranges.length <= 100 &&
    ranges.every(r => r && Number.isFinite(r.startTime) && Number.isFinite(r.endTime) &&
      r.startTime >= 0 && r.endTime - r.startTime > 0.001 && r.endTime <= duration + 0.0001)
}
