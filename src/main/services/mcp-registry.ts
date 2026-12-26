import { randomUUID } from 'node:crypto'
import type { AgentActivityEvent, AgentActionLogEntry, AgentSettings } from '../../shared/agent-types'

export interface Schema {
  type?: 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object'
  description?: string
  enum?: readonly string[]
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: boolean
  items?: Schema
  minItems?: number
  maxItems?: number
  minLength?: number
  minimum?: number
  maximum?: number
  oneOf?: Schema[]
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function conforms(value: unknown, schema: Schema): boolean {
  if (schema.oneOf && schema.oneOf.filter(s => conforms(value, s)).length !== 1) return false
  if (schema.required && (!object(value) || !schema.required.every(k => Object.prototype.hasOwnProperty.call(value, k)))) return false
  switch (schema.type) {
    case 'object':
      return object(value) && Object.entries(value).every(([k, v]) => {
        if (schema.properties && Object.prototype.hasOwnProperty.call(schema.properties, k)) return conforms(v, schema.properties[k])
        return schema.additionalProperties !== false
      })
    case 'array':
      return Array.isArray(value) && value.length >= (schema.minItems ?? 0) && value.length <= (schema.maxItems ?? Infinity) &&
        (!schema.items || value.every(item => conforms(item, schema.items!)))
    case 'string': return typeof value === 'string' && value.length >= (schema.minLength ?? 0) &&
      (!schema.enum || schema.enum.includes(value))
    case 'boolean': return typeof value === 'boolean'
    case 'number': case 'integer': return typeof value === 'number' && Number.isFinite(value) &&
      (schema.type !== 'integer' || Number.isInteger(value)) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity)
    default: return true
  }
}

export interface ToolDefinition {
  name: string
  description: string
  inputSchema: Schema
  mutating: boolean
  mutatesWhen?: (args: Record<string, unknown>) => boolean
}
type Block = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: 'image/jpeg' }
export interface ToolOutput {
  content: Block[]
  activity?: Partial<Pick<AgentActionLogEntry, 'summary' | 'mutated' | 'focusTime' | 'affectedClipIds' | 'affectedSubtitleIds' | 'undoToken'>>
}
export const textResult = (data: unknown): ToolOutput => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })
interface Resource { uri: string; name: string; description: string }
type Handler = (args: Record<string, unknown>, signal: AbortSignal) => Promise<ToolOutput>
export class RpcError extends Error {
  constructor(readonly rpcCode: number, message: string) { super(message) }
}

export class McpRegistry {
  private tools = new Map<string, { definition: ToolDefinition; run: Handler }>()
  private resources = new Map<string, { definition: Resource; read: (signal: AbortSignal) => Promise<unknown> }>()
  constructor(private settings: () => AgentSettings, private activity: (event: AgentActivityEvent) => void) {}

  registerTool<T>(definition: ToolDefinition, run: (args: T, signal: AbortSignal) => Promise<ToolOutput>): void {
    if (this.tools.has(definition.name)) throw new Error('Duplicate tool ' + definition.name)
    this.tools.set(definition.name, { definition, run: (args, signal) => run(args as T, signal) })
  }

  registerResource(definition: Resource, read: (signal: AbortSignal) => Promise<unknown>): void {
    if (this.resources.has(definition.uri)) throw new Error('Duplicate resource ' + definition.uri)
    this.resources.set(definition.uri, { definition, read })
  }

  listTools() {
    return Array.from(this.tools.values(), ({ definition: { name, description, inputSchema, mutating, mutatesWhen } }) =>
      ({ name, description, inputSchema, annotations: { readOnlyHint: !mutating && !mutatesWhen } }))
  }

  listResources() {
    return Array.from(this.resources.values(), r => ({ ...r.definition, mimeType: 'application/json' }))
  }

  async readResource(uri: unknown, signal: AbortSignal) {
    const resource = typeof uri === 'string' && this.resources.get(uri)
    if (!resource) throw new RpcError(-32602, 'Unknown resource')
    return { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(await resource.read(signal)) }] }
  }

  async callTool(name: unknown, args: unknown, signal: AbortSignal, source: 'mcp' | 'assistant' = 'mcp') {
    const started = Date.now()
    const entry: AgentActionLogEntry = { id: randomUUID(), timestamp: new Date(started).toISOString(), source,
      tool: String(name), summary: String(name), status: 'running', mutated: false }
    this.activity({ type: 'start', entry })
    try {
      const tool = typeof name === 'string' && this.tools.get(name)
      if (!tool) throw new RpcError(-32602, 'Unknown tool')
      if (!object(args) || !conforms(args, tool.definition.inputSchema)) throw new RpcError(-32602, 'Invalid arguments for ' + name)
      const mutating = tool.definition.mutating || tool.definition.mutatesWhen?.(args) === true
      if (mutating && this.settings().readOnlyMode) throw new Error('Read-only mode is enabled')
      signal.throwIfAborted()
      const { content, activity } = await tool.run(args, signal)
      const completed = { ...entry, mutated: mutating, ...activity, status: 'success' as const, durationMs: Date.now() - started }
      this.activity({ type: 'complete', entry: completed })
      return { content, ...(source === 'assistant' && { step: { tool: completed.tool, summary: completed.summary, ok: true, mutated: completed.mutated } }) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.activity({ type: 'error', entry: { ...entry, status: 'error', error: message, durationMs: Date.now() - started } })
      if (error instanceof RpcError) throw error
      return { content: [{ type: 'text', text: message }], isError: true }
    }
  }
}
