import { serve, type ServerType } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, expect, it } from 'vitest'
import { Schema } from '@luckylillia-dev/plugin-sdk'
import { setup, TOKEN, until, type Env } from './helpers.js'

// The official MCP client against the endpoint, served by @hono/node-server like the Bot's WebUI serves its routes

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

let env: Env | undefined
let server: ServerType | undefined

afterEach(async () => {
  await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve())
  server = undefined
  await env?.app.dispose()
  env = undefined
})

/** The endpoint on a real port; requests without the login are turned away like the WebUI's authMiddleware does */
async function listen() {
  env = await setup()
  const handler = env.handler()
  const port = await new Promise<number>((resolve) => {
    server = serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request: Request) => request.headers.get('x-webui-token') === TOKEN
        ? handler.fetch(request)
        : Response.json({ success: false, message: '请输入密码' }, { status: 403 }),
    }, info => resolve(info.port))
  })
  return { env, url: new URL(`http://127.0.0.1:${port}/api/mcp`) }
}

it('serves the official MCP client: initialize, list and call, text and images', async () => {
  const { env, url } = await listen()
  env.tools.add({
    name: 'echo',
    description: '原样返回',
    readonly: true,
    parameters: Schema.object({ text: Schema.string().required().description('要返回的话') }),
    execute: async ({ text }: { text: string }) => `echo: ${text}`,
  })
  env.tools.add({ name: 'picture', execute: async () => ({ content: [{ type: 'image', data: new Uint8Array(PNG) }] }) })
  env.tools.add({ name: 'bot_send' })

  const client = new Client({ name: 'e2e', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { 'X-Webui-Token': TOKEN } } })
  await client.connect(transport)
  try {
    expect(client.getServerVersion()).toMatchObject({ name: 'luckylillia' })
    expect(client.getServerCapabilities()).toMatchObject({ tools: {} })
    expect(client.getInstructions()).toContain('groupId')

    const { tools } = await client.listTools()
    expect(tools.map(tool => tool.name)).toEqual(['echo', 'picture'])
    expect(tools[0]).toMatchObject({ description: '原样返回', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } })

    expect(await client.callTool({ name: 'echo', arguments: { text: '你好' } })).toEqual({ content: [{ type: 'text', text: 'echo: 你好' }] })
    expect(await client.callTool({ name: 'picture', arguments: {} })).toEqual({
      content: [{ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }],
    })
    const bad = await client.callTool({ name: 'echo', arguments: {} })
    expect(bad.isError).toBe(true)
    await expect(client.callTool({ name: 'bot_send', arguments: {} })).rejects.toThrow(/Unknown tool/)
    await client.ping()
  } finally {
    await client.close()
  }
})

it('refuses the client without the login', async () => {
  const { url } = await listen()
  const client = new Client({ name: 'e2e', version: '1.0.0' })
  await expect(client.connect(new StreamableHTTPClientTransport(url))).rejects.toThrow()
})

it('cancels a running tool when the HTTP connection closes', async () => {
  const { env, url } = await listen()
  let signal: AbortSignal | undefined
  env.tools.add({
    name: 'slow',
    execute: (_, context) => {
      signal = context.signal
      return new Promise(() => {})
    },
  })
  const controller = new AbortController()
  const pending = fetch(url, {
    method: 'POST',
    signal: controller.signal,
    headers: { 'content-type': 'application/json', 'x-webui-token': TOKEN },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slow' } }),
  })
  await until(() => signal)
  controller.abort()
  await expect(pending).rejects.toThrow()
  await until(() => signal!.aborted)
})
