import type { BrowserWindow } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ExportBatchResult } from '../../shared/export-batch'
import type { ProjectData, ExportOptions } from '../../shared/types'
import { isProjectData } from '../../shared/project-validation'
import { getTimelineDuration } from '../../shared/timeline-utils'
import { normalizeTimelineTransitions } from '../../shared/transition-utils'
import { validateExportOptions, authorizeExportSources } from './export-validation'
import { startTimelineExport } from './export-service'

export async function runExportBatch(
  project: ProjectData, jobs: ExportOptions[], win: BrowserWindow, signal: AbortSignal,
  onItem?: (index: number) => void, checkAccess?: (file: string) => Promise<void>
): Promise<ExportBatchResult> {
  signal.throwIfAborted()
  if (!isProjectData(project) || (!project.clips.length && !project.subtitles?.length) || !jobs.length || jobs.length > 100) {
    throw new Error('Invalid batch or project')
  }
  const paths = new Set<string>()
  const sources = project.clips.map(c => c.filePath)
  const duration = getTimelineDuration(project.clips, project.operationsByClip, project.subtitles)
  // Preflight the entire queue before writing the first file. Batch exports never overwrite.
  for (const job of jobs) {
    validateExportOptions(job)
    if (job.range && job.range.endTime > duration + 0.0001) throw new Error('Batch range outside timeline')
    const key = path.resolve(job.outputPath).toLowerCase()
    if (paths.has(key)) throw new Error('Duplicate output path')
    paths.add(key)
    await checkAccess?.(job.outputPath)
    await assertNewPath(job.outputPath)
  }
  const transitions = normalizeTimelineTransitions(project.transitions ?? [], project.clips, project.operationsByClip)
  const files: ExportBatchResult['files'] = []
  for (const [index, options] of jobs.entries()) {
    if (signal.aborted || win.isDestroyed()) break
    const { outputPath } = options
    try {
      await checkAccess?.(outputPath)
      await authorizeExportSources(sources, outputPath)
      await fs.mkdir(path.dirname(outputPath), { recursive: true })
      await assertNewPath(outputPath)
      signal.throwIfAborted()
      onItem?.(index)
      await startTimelineExport(project.clips, project.operationsByClip, { ...options, projectSettings: project.projectSettings },
        win, transitions, project.audioFades, project.subtitles, project.subtitleStyle, signal, true)
      if (signal.aborted) break
      files.push({ outputPath, bytes: (await fs.stat(outputPath)).size })
    } catch (error) {
      if (signal.aborted) break
      files.push({ outputPath, error: error instanceof Error ? error.message : String(error) })
    }
  }
  return { canceled: signal.aborted || win.isDestroyed(), files }
}

async function assertNewPath(file: string) {
  const exists = await fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e })
  if (exists) throw new Error('Output already exists: ' + path.basename(file))
}
