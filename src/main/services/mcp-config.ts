import { app, safeStorage } from 'electron'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_AGENT_SETTINGS, type AgentSettings, type McpServerStatus } from '../../shared/agent-types'

const userFile = (name: string) => path.join(app.getPath('userData'), name)
export const connectionFilePath = () => userFile('mcp-connection.json')
export const PROTOCOL_VERSION = '2025-03-26'

async function writePrivateFile(file: string, data: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temp, data, { mode: 0o600, flag: 'wx' })
    await fs.rename(temp, file)
  } finally {
    await fs.rm(temp, { force: true })
  }
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

function validPath(value: unknown): value is string {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\x00-\x1f]/.test(value) ||
      value.length > 32768 || value.split(/[\\/]/).includes('..')) return false
  if (process.platform !== 'win32') return true
  // Exclude device namespaces, alternate data streams and Win32 filename aliases.
  return !/^[\\/]{2}[?.][\\/]/.test(value) && !/[:*?"<>|]/.test(value.replace(/^[a-z]:/i, '')) &&
    !value.split(/[\\/]/).some(part => part !== '.' && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))
}

export async function canonicalOutputPath(candidate: string): Promise<string> {
  if (!validPath(candidate)) throw new Error('Expected an absolute path without traversal')
  const segments: string[] = []
  let current = path.resolve(candidate)
  while (true) {
    try {
      const real = await fs.realpath(current)
      if (segments.length && !(await fs.stat(real)).isDirectory()) throw new Error('Invalid output directory')
      return path.join(real, ...segments.reverse())
    } catch (error) {
      if (!missing(error)) throw error
      // A dangling symlink is an existing entry, not an uncreated output file.
      const existing = await fs.lstat(current).catch(e => { if (!missing(e)) throw e })
      const parent = path.dirname(current)
      if (existing || parent === current) throw error
      segments.push(path.basename(current))
      current = parent
    }
  }
}

export async function isPathWithinAllowedDirectories(candidate: string, directories: string[]): Promise<boolean> {
  let target: string
  try { target = await canonicalOutputPath(candidate) } catch { return false }
  for (const directory of directories) {
    if (!validPath(directory)) continue
    try {
      const root = await fs.realpath(directory)
      if (!(await fs.stat(root)).isDirectory()) continue
      const relative = path.relative(root, target)
      if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) return true
    } catch { /* An unavailable directory grants no access. */ }
  }
  return false
}

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

function fields(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => allowed.includes(k)), 'Invalid agent settings fields')
}

export function validateTranscriptionLanguage(language: string): string {
  check(typeof language === 'string' && language.trim() === language &&
    /^(auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$/i.test(language), 'Invalid transcription language')
  return language.toLowerCase()
}

export function loopbackTranscriptionUrl(input: string): URL {
  const url = new URL(input)
  check(['http:', 'https:'].includes(url.protocol) && !url.password && !url.username &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Transcription requires an HTTP(S) loopback URL')
  return url
}

export function validateAgentSettings(input: unknown, base = DEFAULT_AGENT_SETTINGS): AgentSettings {
  fields(input, Object.keys(DEFAULT_AGENT_SETTINGS))
  const result = structuredClone(base)
  for (const field of ['mcpEnabled', 'readOnlyMode'] as const) {
    if (field in input) {
      check(typeof input[field] === 'boolean', 'Expected boolean ' + field)
      result[field] = input[field]
    }
  }
  if ('mcpPort' in input) {
    const port = input.mcpPort
    check(typeof port === 'number' && Number.isInteger(port), 'Invalid MCP port')
    result.mcpPort = port === 0 ? 0 : Math.min(65535, Math.max(1024, port))
  }
  if ('allowedDirectories' in input) {
    const dirs = input.allowedDirectories
    check(Array.isArray(dirs) && dirs.length <= 256 && dirs.every(validPath), 'Invalid allowed directories')
    result.allowedDirectories = Array.from(new Set(dirs.map(dir => path.resolve(dir))))
  }
  for (const field of ['assistant', 'transcription'] as const) {
    if (!(field in input)) continue
    const patch = input[field]
    fields(patch, Object.keys(DEFAULT_AGENT_SETTINGS[field]))
    for (const [key, value] of Object.entries(patch)) {
      if (key === 'enabled') check(typeof value === 'boolean', 'Invalid assistant setting')
      else check(typeof value === 'string' && value.length <= 32768 && !/[\x00-\x1f]/.test(value), 'Invalid ' + key)
      if (key === 'engine') check(['auto', 'whisper-cpp', 'whisper-cli', 'local-http'].includes(String(value)), 'Unknown engine')
      if (key === 'language') validateTranscriptionLanguage(String(value))
      if (key === 'localHttpUrl' && value) loopbackTranscriptionUrl(String(value))
      if (key === 'baseUrl' && value) {
        const url = new URL(String(value))
        check(['https:', 'http:'].includes(url.protocol) && !url.password && !url.username, 'Invalid service URL')
      }
    }
    Object.assign(result[field], patch)
  }
  delete result.assistant.hasApiKey
  return result
}

export async function loadAgentSettings(): Promise<AgentSettings> {
  try {
    return validateAgentSettings(JSON.parse(await fs.readFile(userFile('agent-settings.json'), 'utf8')))
  } catch (error) {
    if (!missing(error)) console.warn('Could not load agent settings. Using disabled defaults.')
    return structuredClone(DEFAULT_AGENT_SETTINGS)
  }
}

export async function saveAgentSettings(settings: AgentSettings): Promise<void> {
  await writePrivateFile(userFile('agent-settings.json'), JSON.stringify(validateAgentSettings(settings), null, 2))
}

let tokenQueue: Promise<unknown> = Promise.resolve()
function tokenOperation(rotate: boolean): Promise<string> {
  const result = tokenQueue.then(async () => {
    const file = userFile('mcp-token.dat')
    if (!rotate) {
      try {
        const token = await fs.readFile(file, 'utf8')
        if (/^[a-f0-9]{64}$/.test(token)) return token
        throw new Error('Invalid MCP token file. Rotate the token to recover.')
      } catch (error) { if (!missing(error)) throw error }
    }
    const token = randomBytes(32).toString('hex')
    await writePrivateFile(file, token)
    return token
  })
  tokenQueue = result.catch(() => {})
  return result
}
export const getMcpToken = () => tokenOperation(false)
export const rotateMcpToken = () => tokenOperation(true)

const assistantFile = () => userFile('assistant-key.dat')
function requireEncryption(): void {
  if (!safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('Secure OS credential storage is unavailable')
  }
}

export async function setAssistantApiKey(key: string): Promise<void> {
  requireEncryption()
  check(typeof key === 'string' && key.trim() && key.length <= 16384, 'Invalid Assistant API key')
  await writePrivateFile(assistantFile(), safeStorage.encryptString(key))
}

export async function getAssistantApiKey(): Promise<string | null> {
  try {
    const data = await fs.readFile(assistantFile())
    requireEncryption()
    return safeStorage.decryptString(data)
  } catch (error) { if (missing(error)) return null; throw error }
}

export async function hasAssistantApiKey(): Promise<boolean> {
  try { return (await fs.stat(assistantFile())).size > 0 } catch (error) { if (missing(error)) return false; throw error }
}
export const clearAssistantApiKey = () => fs.rm(assistantFile(), { force: true })

export function writeMcpConnection(url: string, port: number, token: string): Promise<void> {
  return writePrivateFile(connectionFilePath(), JSON.stringify({
    url, port, token, pid: process.pid, protocolVersion: PROTOCOL_VERSION, startedAt: new Date().toISOString()
  }))
}
export const removeMcpConnection = () => fs.rm(connectionFilePath(), { force: true })

export async function getMcpClientConfigSnippets(status: McpServerStatus, bridgeScriptPath: string) {
  const connection = connectionFilePath()
  const stdio = { command: 'node', args: [bridgeScriptPath], env: { ZCLIP_MCP_CONNECTION_FILE: connection } }
  const config = JSON.stringify({ mcpServers: { zclip: stdio } }, null, 2)
  const codex = ['[mcp_servers.zclip]', 'command = "node"', 'args = ' + JSON.stringify(stdio.args),
    '[mcp_servers.zclip.env]', 'ZCLIP_MCP_CONNECTION_FILE = ' + JSON.stringify(connection)].join('\n')
  const streamableHttp = status.running && status.url ? JSON.stringify({ mcpServers: { zclip: {
    type: 'http', url: status.url, headers: { Authorization: 'Bearer ' + await getMcpToken() }
  } } }, null, 2) : ''
  return { claudeCode: config, codex, cursor: config, claudeDesktop: config, streamableHttp }
}
