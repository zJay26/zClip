// Run against an unpacked build with an isolated profile, using its bundled stdio bridge and binaries.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'

const appDir = path.resolve(process.argv[2] || process.env.ZCLIP_PACKAGED_DIR || 'release/win-unpacked')
const exe = path.join(appDir, 'zClip.exe')
const resource = (...parts) => path.join(appDir,'resources',...parts)
await fs.access(exe)
const build = path.resolve('build')
const root = await fs.mkdtemp(path.join(build, 'agent-qa-'))
const profile = path.join(root, 'profile')
const media = path.join(root, '剪辑 素材')
const video = path.join(media, '镜头.mp4')
const connection = path.join(profile, 'mcp-connection.json')
let app, bridge, replies, id = 0

async function until(check, label) {
  for (let t = Date.now(); Date.now()-t < 45000; ) {
    if (app.exitCode !== null) throw new Error('zClip exited during ' + label)
    const result = await check()
    if (result) return result
    await sleep(200)
  }
  throw new Error('Timed out waiting for ' + label)
}

async function rpc(method, params) {
  bridge.stdin.write(JSON.stringify({jsonrpc:'2.0', id: ++id, method, params}) + '\n')
  const timeout = setTimeout(() => bridge.kill(), 60000)
  try {
    const {value, done} = await replies.next()
    assert(!done, 'Bridge stopped at ' + method)
    const response = JSON.parse(value)
    assert.equal(response.id, id)
    if (response.error) throw new Error(response.error.message)
    return response.result
  } finally { clearTimeout(timeout) }
}
async function tool(name, args = {}, frames = 0) {
  const result = await rpc('tools/call', { name, arguments: args })
  if (result.isError) throw new Error(name + ' ' + result.content[0].text)
  const images = result.content.filter(item => item.type === 'image')
  assert.equal(images.length, frames)
  for (const item of images) {
    const data = Buffer.from(item.data, 'base64')
    assert(data.length > 300 && data.readUInt16BE(0) === 0xffd8)
  }
  return JSON.parse(result.content[0].text)
}
async function stop(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return
  const stopped = once(proc, 'exit')
  proc.kill()
  await stopped
}

try {
  await Promise.all([fs.mkdir(profile), fs.mkdir(media)])
  await fs.writeFile(path.join(profile, 'agent-settings.json'), JSON.stringify({
    mcpEnabled:true, mcpPort:0, allowedDirectories:[media], readOnlyMode:false
  }))
  execFileSync(resource('ffmpeg','ffmpeg.exe'), ['-v','error','-nostdin','-f','lavfi','-i',
    'testsrc2=size=320x180:rate=30:duration=3','-f','lavfi','-i','sine=frequency=440:duration=3',
    '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-shortest',video], { windowsHide:true })
  app = spawn(exe, ['--user-data-dir=' + profile, '--disable-gpu'], {windowsHide:true,stdio:'ignore'})
  await until(async () => {
    try { return JSON.parse(await fs.readFile(connection, 'utf8')).pid === app.pid } catch { return false }
  }, 'isolated MCP server')
  const env = { ...process.env, ZCLIP_MCP_CONNECTION_FILE: connection }
  delete env.ZCLIP_MCP_URL
  delete env.ZCLIP_MCP_TOKEN
  bridge = spawn(process.execPath,[resource('mcp','zclip-mcp-stdio.mjs')], {env, windowsHide:true})
  replies = createInterface({input:bridge.stdout})[Symbol.asyncIterator]()
  const init = await rpc('initialize', {protocolVersion:'2025-03-26', capabilities:{}, clientInfo:{name:'zclip-qa',version:'1'}})
  assert.match(init.instructions,/inspect_timeline/)
  const tools = await rpc('tools/list', {})
  assert(tools.tools.some(t => t.name === 'preview_timeline'))
  await until(() => tool('inspect_timeline').catch(() => false), 'editor')
  const workspace = await tool('get_workspace')
  assert.deepEqual(workspace.allowedDirectories,[media])
  assert.equal(workspace.readOnlyMode,false)
  assert.deepEqual((await tool('list_media', {directory:media})).names,['镜头.mp4'])
  await tool('import_media', { filePaths:[video] })
  const before = await tool('inspect_timeline')
  const clipId = before.clips.find(c => c.track === 'video')?.id
  assert(clipId && before.duration >= 3)
  const guard = ({documentId, documentRevision}) => ({expectedDocumentId:documentId,expectedRevision:documentRevision})
  const commands = [
    {type:'set_clip_operation', clipId, operation:'privacy', enabled:true,
      params:{mode:'mosaic',x:10,y:20,width:40,height:30,strength:65}},
    {type:'cut_ranges', clipId, ranges:[{startTime:1,endTime:1.5}]},
    {type:'add_subtitle', text:'片头 Title', startTime:0, endTime:1,
      title:{x:50,y:20,fontSize:32,fontColor:'#FFFFFF',backgroundColor:'#000000',backgroundOpacity:50,bold:true}}
  ]
  const plan = {...guard(before),commands}
  const trial = await tool('batch_edit',{...plan,dryRun:true})
  assert.equal(trial.durationDelta,-0.5)
  assert.equal(trial.after.cues,1)
  await tool('preview_timeline',{...plan,timestamps:[0.2,1.8]},2)
  assert.deepEqual(await tool('inspect_timeline'),before)
  await tool('batch_edit',plan)
  const edited = await tool('inspect_timeline',{includeText:true})
  assert.equal(edited.cues[0].text,'片头 Title')
  assert.equal(edited.duration,trial.after.duration)
  assert(edited.clips.some(c => c.effects.some(op => op.type === 'privacy')))
  await assert.rejects(tool('batch_edit',plan),/revision|changed|stale/i)
  console.log('PASS stdio discovery, media, simulated edits, rendered previews, atomic edit and revision guard')
  const checkpoint = { ...guard(edited), outputPath:path.join(media,'备份.zclip') }
  await tool('save_project_copy',checkpoint)
  const snapshot = JSON.parse(await fs.readFile(checkpoint.outputPath,'utf8'))
  assert.equal(snapshot.schemaVersion,2)
  await assert.rejects(tool('save_project_copy',checkpoint),/exist/i)
  const jobs = [0,1].map(i => ({
    outputPath:path.join(media, i + '.mp4'), format:'mp4',quality:'medium',resolution:'original',
    targetSizeMB:0.4, range:{startTime:i, endTime:i+1}
  }))
  const job = await tool('export_batch',{...guard(edited),jobs})
  const completed = await until(async () => {
    const status = await tool('get_export_job',{id:job.id})
    return status.status !== 'running' && status
  },'two exports')
  assert.equal(completed.status,'completed',JSON.stringify(completed))
  assert.equal(completed.result.files.length,2)
  for (const {outputPath:filePath} of jobs) {
    const report = await tool('verify_export',{filePath, expectedDuration:1, maxBytes:400000, requireAudio:true, requireVideo:true})
    assert(report.ok,JSON.stringify(report))
  }
  await assert.rejects(tool('undo',guard(before)),/revision|changed|stale/i)
  await tool('undo',guard(edited))
  assert.equal((await tool('inspect_timeline')).duration,before.duration)
  await tool('redo')
  assert.equal((await tool('inspect_timeline')).duration,edited.duration)
  const pending = await tool('export_batch',{jobs: Array.from({length:20},(_,i) => ({
    ...jobs[0], outputPath:path.join(media,'cancel-' + i + '.mp4')
  }))})
  const canceled = await tool('cancel_export_job',{id:pending.id})
  assert.equal(canceled.status,'canceled')
  assert(!(await fs.readdir(media)).includes('cancel-19.mp4'))
  console.log('PASS project checkpoint, non-overwrite, batch export, size, stream and duration verification, undo/redo, cancellation')
} finally {
  await stop(bridge)
  await stop(app)
  assert.equal(path.dirname(path.resolve(root)),build)
  assert(path.basename(root).startsWith('agent-qa-'))
  await fs.rm(root, {recursive:true,force:true,maxRetries:10,retryDelay:250})
}
