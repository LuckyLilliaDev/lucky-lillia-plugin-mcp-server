import {
  errorResponse,
  INTERNAL_ERROR,
  INVALID_REQUEST,
  isSupportedVersion,
  PARSE_ERROR,
  type JsonRpcResponse,
  type Outcome,
} from './protocol.js'

// The HTTP side of MCP's Streamable HTTP transport, stateless: one JSON-RPC message per POST, answered with JSON.
// The WebUI login was checked before a request gets here (the route lives under /api/); what is left are the checks
// MCP asks of a server and that the login does not cover.

export const MCP_PATH = '/api/mcp'
export const BODY_LIMIT = 1024 * 1024

export interface HandlerOptions {
  handle(message: unknown, meta: { client: string; signal: AbortSignal }): Promise<Outcome>
  /** Origins besides the WebUI's own that may call, e.g. `http://localhost:6274` for the MCP Inspector */
  allowedOrigins(): readonly string[]
  /**
   * Whether this instance sits behind the instance manager's gateway. The gateway checks the login and passes on
   * neither the X-Webui-Token header nor the token query, so how the client sent it cannot be told any more
   */
  behindGateway(): boolean
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  })

const rpcError = (status: number, code: number, message: string) => json(status, errorResponse(null, code, message))

/** A name for the log and the session's `mcp:<client>`, from the User-Agent: `claude-code/2.1.0 (...)` → `claude-code` */
export function clientName(userAgent: string | null): string {
  const first = (userAgent ?? '').trim().split(/[\s/]/)[0] ?? ''
  const cleaned = first.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32)
  return cleaned || 'client'
}

const originOf = (value: string) => {
  try {
    return new URL(value).origin
  } catch {
    return undefined
  }
}

/**
 * MCP servers have to check Origin against DNS rebinding. A request without one (a CLI client, not a browser) passes:
 * a page of another site cannot add the login header anyway. With one it has to be the WebUI's own address, as the
 * client asked for it (Host, or the gateway's X-Forwarded-Host), or one of the allowed origins.
 */
export function originAllowed(request: Request, allowed: readonly string[]): boolean {
  const origin = request.headers.get('origin')
  if (origin === null) return true
  const parsed = origin === 'null' ? undefined : (() => {
    try {
      return new URL(origin)
    } catch {
      return undefined
    }
  })()
  if (!parsed) return false
  const hosts = [new URL(request.url).host, request.headers.get('host'), request.headers.get('x-forwarded-host')]
  if (hosts.some(host => host && host.toLowerCase() === parsed.host.toLowerCase())) return true
  return allowed.some(entry => originOf(entry.trim()) === parsed.origin)
}

/** The body as text, or `too-large` past the limit */
async function readBody(request: Request, limit: number): Promise<string | 'too-large'> {
  const length = Number(request.headers.get('content-length'))
  if (Number.isFinite(length) && length > limit) return 'too-large'
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return 'too-large'
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function createHandler(options: HandlerOptions) {
  async function serve(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname.replace(/\/+$/, '')
    if (path !== MCP_PATH) return json(404, { success: false, message: '接口不存在' })
    // Stateless: no stream for the server to send on (GET) and no session to end (DELETE)
    if (request.method !== 'POST') return json(405, { success: false, message: 'MCP 只接受 POST' }, { allow: 'POST' })
    if (!originAllowed(request, options.allowedOrigins())) {
      return json(403, { success: false, message: `不接受来自 ${request.headers.get('origin')} 的请求；需要时把它加到插件设置的「允许的 Origin」` })
    }
    // The WebUI also takes its login from the query (?token=), where it ends up in logs and histories: not for MCP
    if (!options.behindGateway() && !request.headers.get('x-webui-token')) {
      return json(401, { success: false, message: '请用 X-Webui-Token 请求头传 WebUI 登录，不要放在网址里' })
    }
    const version = request.headers.get('mcp-protocol-version')
    if (version !== null && !isSupportedVersion(version.trim())) {
      return rpcError(400, INVALID_REQUEST, `Unsupported MCP-Protocol-Version: ${version}`)
    }
    if (!(request.headers.get('content-type') ?? '').toLowerCase().includes('application/json')) {
      return rpcError(415, INVALID_REQUEST, 'Content-Type must be application/json')
    }
    const body = await readBody(request, BODY_LIMIT)
    if (body === 'too-large') return rpcError(413, INVALID_REQUEST, `Request body over ${BODY_LIMIT} bytes`)
    let message: unknown
    try {
      message = JSON.parse(body)
    } catch {
      return rpcError(400, PARSE_ERROR, 'Parse error: the body is not JSON')
    }
    const outcome = await options.handle(message, { client: clientName(request.headers.get('user-agent')), signal: request.signal })
    if (outcome.kind === 'accepted') return new Response(null, { status: 202 })
    return json(outcome.kind === 'invalid' ? 400 : 200, outcome.body satisfies JsonRpcResponse)
  }

  return {
    async fetch(request: Request): Promise<Response> {
      try {
        return await serve(request)
      } catch (error) {
        return rpcError(500, INTERNAL_ERROR, error instanceof Error ? error.message : String(error))
      }
    },
  }
}
