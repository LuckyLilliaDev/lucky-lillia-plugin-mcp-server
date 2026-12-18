import { toMcpResult, type ContentOptions, type McpToolResult } from './content.js'
import { errorText, runTool } from './run.js'
import type { Tools } from './types.js'

// The MCP server side, one JSON-RPC message at a time and keeping no state between them (stateless Streamable HTTP):
// initialize, ping, tools/list and tools/call.

/** Newest first: what initialize answers when the client asks for one it does not know */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const
export const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0]

export const isSupportedVersion = (version: string) => (PROTOCOL_VERSIONS as readonly string[]).includes(version)

export const PARSE_ERROR = -32700
export const INVALID_REQUEST = -32600
export const METHOD_NOT_FOUND = -32601
export const INVALID_PARAMS = -32602
export const INTERNAL_ERROR = -32603

export type JsonRpcId = string | number

export interface JsonRpcError {
  code: number
  message: string
  data?: unknown
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: JsonRpcId | null
  result?: unknown
  error?: JsonRpcError
}

/**
 * What became of a message: `accepted` for a notification or a client's response (HTTP 202, no body), `invalid` for
 * one that is no request we take (HTTP 400 with the error), `response` for the answer to a request (HTTP 200)
 */
export type Outcome =
  | { kind: 'accepted' }
  | { kind: 'invalid'; body: JsonRpcResponse }
  | { kind: 'response'; body: JsonRpcResponse }

export interface Log {
  info(message: string): void
  debug(message: string): void
}

export interface McpServerOptions {
  info: { name: string; title?: string; version: string }
  instructions?: string
  tools(): Tools | undefined
  /** Read again for every message, so settings apply at once */
  filter(): (name: string) => boolean
  outputLimit(): number
  fetchImage?: ContentOptions['fetchImage']
  logger?: Log
}

export interface MessageMeta {
  /** Who is calling, for the session and the log: letters, digits, `.`, `_` and `-` only */
  client: string
  /** Aborted when the client goes away */
  signal: AbortSignal
}

export const errorResponse = (id: JsonRpcId | null, code: number, message: string, data?: unknown): JsonRpcResponse =>
  ({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } })

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

const preview = (value: unknown, max = 500) => {
  const text = JSON.stringify(value) ?? ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

const quiet: Log = { info() {}, debug() {} }

export function createMcpServer(options: McpServerOptions) {
  const log = options.logger ?? quiet
  let calls = 0

  function registry(): Tools {
    const tools = options.tools()
    if (!tools) throw new Error('AI 工具服务（tools）不可用')
    return tools
  }

  function initialize(params: Record<string, unknown>) {
    const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : ''
    return {
      protocolVersion: isSupportedVersion(asked) ? asked : LATEST_PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: options.info,
      ...options.instructions ? { instructions: options.instructions } : {},
    }
  }

  function listTools() {
    const tools = registry()
    const allow = options.filter()
    const readonly = new Map(tools.list(def => allow(def.name)).map(def => [def.name, !!def.readonly]))
    return {
      tools: tools.specs(def => allow(def.name)).map(spec => ({
        name: spec.name,
        description: spec.description,
        inputSchema: { ...spec.parameters, type: 'object' },
        annotations: { readOnlyHint: readonly.get(spec.name) ?? false },
      })),
    }
  }

  async function callTool(id: JsonRpcId, params: Record<string, unknown>, meta: MessageMeta): Promise<JsonRpcResponse> {
    const name = params.name
    if (typeof name !== 'string' || !name) return errorResponse(id, INVALID_PARAMS, 'tools/call needs the name of a tool')
    if (params.arguments !== undefined && params.arguments !== null && !isObject(params.arguments)) {
      return errorResponse(id, INVALID_PARAMS, 'tools/call arguments must be an object')
    }
    const def = options.filter()(name) ? registry().get(name) : undefined
    if (!def) return errorResponse(id, INVALID_PARAMS, `Unknown tool: ${name}`)
    const args = params.arguments ?? {}
    const number = ++calls
    const session = Object.freeze({ id: `mcp:${number}`, chat: `mcp:${meta.client}`, byOwner: true })
    const call = { id: String(id), name, arguments: JSON.stringify(args) }
    log.debug(`${name}（${meta.client}）参数：${preview(args)}`)
    const started = Date.now()
    let result: McpToolResult
    try {
      const raw = await runTool(def, args, {
        session,
        call,
        signal: meta.signal,
        progress: text => log.debug(`${name}（${meta.client}）：${text}`),
      })
      result = await toMcpResult(raw, { limit: options.outputLimit(), fetchImage: options.fetchImage, signal: meta.signal })
    } catch (error) {
      result = { content: [{ type: 'text', text: `出错了：${errorText(error)}` }], isError: true }
    }
    log.info(`${name}（${meta.client}）${result.isError ? '失败' : '完成'}，${Date.now() - started} ms`)
    return { jsonrpc: '2.0', id, result }
  }

  async function dispatch(id: JsonRpcId, method: string, params: Record<string, unknown>, meta: MessageMeta): Promise<JsonRpcResponse> {
    switch (method) {
      case 'initialize':
        log.debug(`initialize（${meta.client}）：${preview(params.clientInfo)} ${String(params.protocolVersion)}`)
        return { jsonrpc: '2.0', id, result: initialize(params) }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} }
      case 'tools/list':
        if (params.cursor !== undefined && typeof params.cursor !== 'string') {
          return errorResponse(id, INVALID_PARAMS, 'cursor must be a string')
        }
        // One page holds them all
        return { jsonrpc: '2.0', id, result: listTools() }
      case 'tools/call':
        return callTool(id, params, meta)
      default:
        return errorResponse(id, METHOD_NOT_FOUND, `Method not found: ${method}`)
    }
  }

  async function handle(message: unknown, meta: MessageMeta): Promise<Outcome> {
    if (Array.isArray(message)) {
      return { kind: 'invalid', body: errorResponse(null, INVALID_REQUEST, 'Batches are not supported: send one JSON-RPC message per request') }
    }
    if (!isObject(message) || message.jsonrpc !== '2.0') {
      return { kind: 'invalid', body: errorResponse(null, INVALID_REQUEST, 'Invalid Request: not a JSON-RPC 2.0 message') }
    }
    const hasId = message.id !== undefined
    if (typeof message.method === 'string') {
      // notifications/initialized, notifications/cancelled and the like: nothing to do in a stateless server
      if (!hasId) return { kind: 'accepted' }
      const id = message.id
      if (typeof id !== 'string' && typeof id !== 'number') {
        return { kind: 'invalid', body: errorResponse(null, INVALID_REQUEST, 'Invalid Request: id must be a string or a number') }
      }
      if (message.params !== undefined && !isObject(message.params)) {
        return { kind: 'response', body: errorResponse(id, INVALID_PARAMS, 'params must be an object') }
      }
      try {
        return { kind: 'response', body: await dispatch(id, message.method, message.params ?? {}, meta) }
      } catch (error) {
        return { kind: 'response', body: errorResponse(id, INTERNAL_ERROR, errorText(error)) }
      }
    }
    // A client's answer to a request of ours: we send none, so there is nothing to match it with
    if (hasId && ('result' in message || 'error' in message)) return { kind: 'accepted' }
    return { kind: 'invalid', body: errorResponse(null, INVALID_REQUEST, 'Invalid Request') }
  }

  return { handle }
}
