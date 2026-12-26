#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import path from 'node:path'

const env = process.env
const userHome = env.USERPROFILE || env.HOME

async function connection() {
  if (env.ZCLIP_MCP_URL || env.ZCLIP_MCP_TOKEN) return { url: env.ZCLIP_MCP_URL, token: env.ZCLIP_MCP_TOKEN }
  const files = env.ZCLIP_MCP_CONNECTION_FILE ? [env.ZCLIP_MCP_CONNECTION_FILE] : [
    env.APPDATA && path.join(env.APPDATA, 'zClip', 'mcp-connection.json'),
    userHome && path.join(env.XDG_CONFIG_HOME || path.join(userHome, '.config'), 'zClip', 'mcp-connection.json'),
    userHome && path.join(userHome, 'Library', 'Application Support', 'zClip', 'mcp-connection.json')
  ].filter(Boolean)
  for (const file of files) {
    try { return JSON.parse(await readFile(file, 'utf8')) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  throw new Error('Connection file missing')
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
async function forward(line) {
  let message
  try { message = JSON.parse(line) } catch { return rpcError(null, -32700, 'Parse error') }
  try {
    const { url, token } = await connection()
    const target = new URL(url)
    if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(target.hostname) ||
        target.username || target.password || !token) throw new Error('Invalid connection settings')
    const response = await fetch(new URL('/mcp', target), { method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: line })
    if (response.status === 202) return
    if (response.ok || response.status === 400) return await response.json()
    throw new Error('MCP unavailable')
  } catch {
    const actionable = 'Open zClip, enable its local MCP server, and check the connection file or ZCLIP_MCP_URL and ZCLIP_MCP_TOKEN.'
    if (Array.isArray(message)) {
      const errors = message.filter(m => m && Object.hasOwn(m, 'id')).map(m => rpcError(m.id, -32000, actionable))
      if (errors.length) return errors
    } else if (message && Object.hasOwn(message, 'id')) return rpcError(message.id, -32000, actionable)
  }
}

async function writeLine(line) {
  if (!line.trim()) return
  const reply = await forward(line)
  if (reply !== undefined) await new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(reply) + '\n', error => error ? reject(error) : resolve())
  })
}

process.stdin.setEncoding('utf8')
let pending = ''
for await (const chunk of process.stdin) {
  const lines = (pending + chunk).split('\n')
  pending = lines.pop()
  for (const line of lines) await writeLine(line)
}
await writeLine(pending)
