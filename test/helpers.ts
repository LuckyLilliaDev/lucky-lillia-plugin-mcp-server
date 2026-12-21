import { Context, Schema, Service } from '@luckylillia-dev/plugin-sdk'
import { createTestApp, type TestApp } from '@luckylillia-dev/plugin-sdk/testing'
import * as plugin from '../src/index.js'
import type { Config } from '../src/config.js'
import type { ToolDefinition, ToolSpec } from '../src/types.js'

/** A stand-in for the core's `tools` registry: list / get / specs, by name */
export class FakeTools extends Service {
  readonly defs = new Map<string, ToolDefinition>()

  constructor(ctx: Context) {
    super(ctx, 'tools')
  }

  add(def: Partial<ToolDefinition> & { name: string }) {
    this.defs.set(def.name, {
      description: `${def.name} 工具`,
      parameters: Schema.object({}),
      execute: async () => 'ok',
      ...def,
    } as ToolDefinition)
  }

  list(filter?: (def: ToolDefinition) => boolean) {
    const all = [...this.defs.values()].sort((a, b) => a.name < b.name ? -1 : 1)
    return filter ? all.filter(filter) : all
  }

  get(name: string) {
    return this.defs.get(name)
  }

  specs(filter?: (def: ToolDefinition) => boolean): ToolSpec[] {
    return this.list(filter).map(def => ({
      name: def.name,
      description: def.description,
      parameters: { type: 'object', properties: Object.fromEntries(Object.keys(def.parameters.dict ?? {}).map(key => [key, { type: 'string' }])) },
    }))
  }
}

type Handler = { fetch(request: Request): Response | Promise<Response> }

/** A stand-in for `webuiServer`: keeps what is mounted, by prefix */
export class FakeWebui extends Service {
  readonly routes = new Map<string, { handler: Handler; public: boolean }>()

  constructor(ctx: Context) {
    super(ctx, 'webuiServer')
  }

  route(prefix: string, handler: Handler, options: { public?: boolean } = {}) {
    this.routes.set(prefix, { handler, public: !!options.public })
    return () => void this.routes.delete(prefix)
  }
}

export const BASE = 'http://127.0.0.1:3080'
export const TOKEN = 'a'.repeat(64)

export async function until(check: () => unknown, timeout = 2000) {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('timed out waiting')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

export interface Env {
  app: TestApp
  tools: FakeTools
  webui: FakeWebui
  fiber: Awaited<ReturnType<Context['plugin']>>
  handler(): Handler
  /** A raw request to the endpoint */
  request(init: RequestInit & { path?: string }): Promise<Response>
  /** A JSON-RPC message, with the headers a CLI client sends */
  post(message: unknown, headers?: Record<string, string>): Promise<Response>
  /** A request and its result, failing on a JSON-RPC error */
  rpc(method: string, params?: unknown): Promise<any>
}

export async function setup(config?: Partial<Config>): Promise<Env> {
  const app = await createTestApp()
  const toolsKey = app.ctx[Context.isolate].tools
  if (toolsKey) await app.ctx.reflect.store[toolsKey]?.ctx?.fiber?.dispose()
  await app.ctx.plugin(FakeTools)
  await app.ctx.plugin(FakeWebui)
  await until(() => app.ctx.get('tools') && app.ctx.get('webuiServer'))
  const tools = app.ctx.get('tools') as unknown as FakeTools
  const webui = app.ctx.get('webuiServer') as unknown as FakeWebui
  const rawFiber = app.ctx.use(plugin, config as Config)
  await rawFiber
  const fiber = { update: rawFiber.update.bind(rawFiber), dispose: rawFiber.dispose.bind(rawFiber) } as any
  await until(() => webui.routes.has('/api/mcp'))
  const handler = () => webui.routes.get('/api/mcp')!.handler
  const request = ({ path = '/api/mcp', ...init }: RequestInit & { path?: string }) => Promise.resolve(handler().fetch(new Request(BASE + path, init)))
  const post = (message: unknown, headers: Record<string, string> = {}) => request({
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-webui-token': TOKEN, 'user-agent': 'claude-code/2.1.0 (cli)', ...headers },
    body: typeof message === 'string' ? message : JSON.stringify(message),
  })
  let id = 0
  const rpc = async (method: string, params?: unknown) => {
    const response = await post({ jsonrpc: '2.0', id: ++id, method, ...params === undefined ? {} : { params } })
    const body = await response.json()
    if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code })
    return body.result
  }
  return { app, tools, webui, fiber, handler, request, post, rpc }
}
