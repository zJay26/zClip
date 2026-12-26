import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { McpHost } from './mcp-tools'
import type { EditorCommand, RevisionGuard } from '../../shared/agent-types'
import type { ExportOptions, ProjectData } from '../../shared/types'
import type { ExportBatchResult } from '../../shared/export-batch'
import { isProjectData, sanitizeProjectForPersistence } from '../../shared/project-validation'
import { getTimelineDuration } from '../../shared/timeline-utils'
import { assertAuthorizedMediaPath, isSupportedMediaPath } from '../security/media-access'
import { authorizeExportSources } from './export-validation'
import { runExportBatch } from './export-batch'
import { publishNewFile } from './publish-new-file'
import { startTimelineExport } from './export-service'
import { probe, ffmpegPath } from './ffmpeg'
import { McpRegistry, type Schema, textResult } from './mcp-registry'

const fields = (properties: Record<string, Schema>, required: string[] = []): Schema =>
  ({ type: 'object', properties, required, additionalProperties: false })
const str: Schema = { type: 'string', minLength: 1 }
const integer: Schema = { type: 'integer', minimum: 0 }
const time: Schema = { type: 'number', minimum: 0 }
export const guards = { expectedDocumentId: str, expectedRevision: integer }

async function getSnapshot(host: McpHost, signal: AbortSignal, guard: RevisionGuard, preview?: { commands?: EditorCommand[] }) {
  const { expectedDocumentId, expectedRevision } = guard
  const result = await host.command({ type: 'get_export_snapshot', expectedDocumentId, expectedRevision,
    previewCommands: preview?.commands, commitDrafts: !preview }, signal)
  signal.throwIfAborted()
  if (!result.ok || !isProjectData(result.data)) throw new Error(result.error || 'Invalid project')
  return result.data
}

async function preview(project: ProjectData, timestamps: number[], host: McpHost, signal: AbortSignal) {
  const duration = getTimelineDuration(project.clips, project.operationsByClip, project.subtitles)
  if (timestamps.some(time => time >= duration)) throw new Error('Frame time must be before the end of the timeline')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'zclip-preview-'))
  const result = textResult({ duration, timestamps, resolution: '480p', source: 'composited timeline' })
  try {
    const fps = project.projectSettings.frameRate ?? 30
    for (const [index, time] of timestamps.entries()) {
      signal.throwIfAborted()
      const outputPath = path.join(dir, index + '.mp4')
      const startTime = Math.floor(time * fps + 1e-7) / fps
      await authorizeExportSources(project.clips.map(c => c.filePath), outputPath)
      await startTimelineExport(project.clips, project.operationsByClip, {
        outputPath, format: 'mp4', resolution: '480p', quality: 'medium',
        range: { startTime, endTime: Math.min(duration, startTime + Math.max(2/fps, 0.15)) },
        projectSettings: project.projectSettings, subtitleMode: 'burn_in'
      }, host.window(), project.transitions, project.audioFades, project.subtitles, project.subtitleStyle, signal)
      signal.throwIfAborted()
      const { stdout } = await promisify(execFile)(ffmpegPath, ['-v','error','-i',outputPath,
        '-frames:v','1','-c:v','mjpeg','-q:v','3','-f','image2pipe','pipe:1'],
      { windowsHide: true, signal, encoding: 'buffer', timeout: 20000, maxBuffer: 4 * 1024 * 1024 })
      if (!stdout.length) throw new Error('No frame at ' + time)
      result.content.push({ type: 'image', mimeType: 'image/jpeg', data: stdout.toString('base64') })
    }
    return result
  } finally { await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 }) }
}

interface Job {
  id: string
  status: 'running' | 'completed' | 'canceled' | 'failed'
  total: number
  current: number
  result?: ExportBatchResult
  error?: string
}

export function registerWorkflow(registry: McpRegistry, host: McpHost, steps: Schema, output: Schema,
  allowed: (input: string) => Promise<string>) {
  registry.registerTool({
    name: 'get_workspace', mutating: false, inputSchema: fields({}),
    description: 'Discover read-only mode and the folders explicitly authorized for media import and new files. Use only when you need filesystem access.'
  }, async () => {
    const { readOnlyMode, allowedDirectories } = host.settings()
    return textResult({ readOnlyMode, allowedDirectories, timeUnit: 'seconds', ranges: '[startTime, endTime)',
      maxEditSteps: 200, maxPreviewFrames: 6, maxExports: 100 })
  })

  registry.registerTool<{directory: string; offset?: number; limit?: number}>({
    name: 'list_media', description: 'Page supported files in one explicitly allowed directory, without recursion. Probe before importing.',
    inputSchema: fields({ directory: str, offset: integer, limit: { type:'integer', minimum: 1, maximum: 100 } }, ['directory']),
    mutating: false
  }, async ({directory, offset=0, limit=50}, signal) => {
    const base = await allowed(directory)
    const entries = (await fs.readdir(base, { withFileTypes: true })).filter(f => f.isFile() && isSupportedMediaPath(path.join(base, f.name)))
      .map(f => f.name).sort((a,b) => a.localeCompare(b,undefined,{numeric:true}))
    signal.throwIfAborted()
    return textResult({ directory: base, names: entries.slice(offset, offset + limit), total: entries.length,
      nextOffset: offset + limit < entries.length ? offset + limit : null })
  })

  registry.registerTool<RevisionGuard & { timestamps: number[]; commands?: EditorCommand[] }>({
    name: 'preview_timeline', mutating: false,
    description: 'Render 1–6 composited JPEG frames at timeline seconds, optionally after applying proposed batch commands to an isolated copy. Does not change the active project. Returns one image per timestamp.',
    inputSchema: fields({ ...guards, timestamps: { type:'array', items: time, minItems: 1, maxItems: 6 }, commands: steps }, ['timestamps'])
  }, async (args, signal) => preview(await getSnapshot(host, signal, args, args), args.timestamps, host, signal))

  registry.registerTool<RevisionGuard & { outputPath: string }>({
    name: 'save_project_copy', mutating: true,
    description: 'Save a new editable .zclip checkpoint in an allowed directory. Never overwrites or switches the current project. Media remains linked.',
    inputSchema: fields({ ...guards, outputPath: str }, ['outputPath'])
  }, async (args, signal) => {
    const outputPath = await allowed(args.outputPath)
    if (path.extname(outputPath).toLowerCase() !== '.zclip') throw new Error('Expected a .zclip file')
    const project = await getSnapshot(host, signal, args)
    await Promise.all([...new Set(project.clips.map(c => c.filePath))].map(file => assertAuthorizedMediaPath(file)))
    const cleaned = sanitizeProjectForPersistence({ ...project, schemaVersion: 2, minReaderVersion: 2 })
    const json = JSON.stringify(cleaned) + '\n'
    if (Buffer.byteLength(json) > 25 * 1024 * 1024 || !isProjectData(cleaned)) throw new Error('Invalid or oversized project')
    await fs.mkdir(path.dirname(outputPath), { recursive:true })
    const tmp = outputPath + '.' + randomUUID() + '.tmp'
    const handle = await fs.open(tmp, 'wx')
    try {
      try { await handle.writeFile(json, 'utf8'); await handle.sync() } finally { await handle.close() }
      signal.throwIfAborted()
      if (host.settings().readOnlyMode || await allowed(outputPath) !== outputPath) throw new Error('Output permission changed')
      await publishNewFile(tmp, outputPath, signal)
    } finally { await fs.unlink(tmp).catch(() => {}) }
    return textResult({ outputPath, bytes: Buffer.byteLength(json), clips: cleaned.clips.length })
  })

  registry.registerTool<{filePath: string; expectedDuration?: number; maxBytes?: number; requireAudio?: boolean; requireVideo?: boolean; requireSubtitles?: boolean}>({
    name:'verify_export', mutating:false,
    description:'Probe an allowed output. Compare byte size, duration (0.1 s tolerance) and required tracks. Inspect returned stream metadata and issues before reporting success.',
    inputSchema: fields({ filePath: str, expectedDuration: time, maxBytes: integer,
      requireAudio: {type:'boolean'}, requireVideo: {type:'boolean'}, requireSubtitles: {type:'boolean'} }, ['filePath'])
  }, async (args, signal) => {
    const file = await allowed(args.filePath)
    if (!/\.(mp4|mov|mkv|webm|webp|gif|mp3|wav|flac|aac|opus)$/i.test(file)) throw new Error('Expected exported media')
    const stat = await fs.stat(file)
    if (!stat.isFile()) throw new Error('Not a media file')
    const meta = await probe(file, { signal, timeoutMs:30000 })
    const streams = (Array.isArray(meta.streams) ? meta.streams : []).map(({codec_type,codec_name,width,height,avg_frame_rate,sample_rate}) =>
      ({type:codec_type,codec:codec_name,width,height,fps:avg_frame_rate,sampleRate:sample_rate}))
    const duration = Number((meta.format as { duration?: string })?.duration)
    const issues: string[] = []
    if (!streams.length || !stat.size) issues.push('empty output')
    if (args.expectedDuration !== undefined && (!Number.isFinite(duration) || Math.abs(duration-args.expectedDuration)>0.1)) issues.push('duration mismatch')
    if (args.maxBytes !== undefined && stat.size > args.maxBytes) issues.push('size exceeded')
    for (const [kind, required] of Object.entries({ video:args.requireVideo, audio:args.requireAudio, subtitle:args.requireSubtitles })) {
      if (required && !streams.some(s => s.type === kind)) issues.push('missing ' + kind)
    }
    return textResult({ ok: !issues.length, issues, streams, duration, bytes: stat.size })
  })

  let active: { job: Job; controller: AbortController; settled: Promise<void> } | undefined
  const jobs = new Map<string,Job>()
  registry.registerTool<RevisionGuard & { jobs: ExportOptions[] }>({
    name:'export_batch', mutating:true,
    description:'Queue 1–100 exports of one immutable snapshot. Each item takes export_timeline settings and a new allowed path. Returns a job ID immediately. Poll get_export_job until terminal and check every file.',
    inputSchema: fields({ ...guards, jobs:{type:'array',items:output,minItems:1,maxItems:100} }, ['jobs'])
  }, async (args, signal) => {
    const project = await getSnapshot(host, signal, args)
    const outputs = await Promise.all(args.jobs.map(async j => ({ ...j, outputPath: await allowed(j.outputPath) })))
    if (active) throw new Error('Another batch is running')
    signal.throwIfAborted()
    const controller = new AbortController()
    const job: Job = { id: randomUUID(), status:'running', total:outputs.length, current:0 }
    if (jobs.size >= 20) jobs.delete(jobs.keys().next().value!)
    jobs.set(job.id, job)
    const settled = runExportBatch(project, outputs, host.window(), controller.signal, index => { job.current = index+1 },
      async file => {
        if (host.settings().readOnlyMode || await allowed(file) !== file) throw new Error('Output permission changed')
      }).then(result => {
        job.result = result
        job.status = result.canceled ? 'canceled' : result.files.some(f => f.error) ? 'failed' : 'completed'
      }, error => {
        job.error = error instanceof Error ? error.message : String(error)
        job.status = controller.signal.aborted ? 'canceled' : 'failed'
      }).finally(() => { active = undefined })
    active = { job, controller, settled }
    return textResult(job)
  })
  for (const cancel of [false,true]) {
    registry.registerTool<{id:string}>({ name: cancel ? 'cancel_export_job' : 'get_export_job',
      description: cancel ? 'Cancel pending and active items. Completed outputs are retained.' : 'Get status, current item, outputs and failures for an export_batch ID.',
      mutating:cancel, inputSchema: fields({id:str},['id'])
    }, async ({ id }) => {
      const job = jobs.get(id)
      if (!job) throw new Error('Unknown or expired job')
      if (cancel && active?.job.id === id) { active.controller.abort(); await active.settled }
      return textResult(job)
    })
  }
  return async () => {
    if (active) { active.controller.abort(); await active.settled }
    jobs.clear()
  }
}
