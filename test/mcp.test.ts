import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { Schema } from '@luckylillia-dev/plugin-sdk'
import { HARNESS_TOOLS } from '../src/filter.js'
import { BODY_LIMIT } from '../src/http.js'
import { INSTRUCTIONS } from '../src/index.js'
import { LATEST_PROTOCOL } from '../src/protocol.js'
import type { ToolContext } from '../src/types.js'
import { BASE, setup, TOKEN, type Env } from './helpers.js'
import pkg from '../package.json' with { type: 'json' }

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

let env: Env | undefined
let server: Server | undefined

afterEach(async () => {
  await env?.app.dispose()
  env = undefined
  await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve())
  server = undefined
  delete process.env.LLBOT_GATEWAY_SECRET
})

async function start(config?: Parameters<typeof setup>[0]) {
  env = await setup(config)
  return env
}

describe('initialize', () => {
  it('echoes a protocol version it supports and offers tools', async () => {
    const { rpc } = await start()
    const result = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    expect(result).toEqual({
      protocolVersion: '2025-06-18',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'luckylillia', title: 'LuckyLillia Bot', version: pkg.version },
      instructions: INSTRUCTIONS,
    })
  })

  it('answers with the latest version for one it does not know', async () => {
    const { rpc } = await start()
    expect((await rpc('initialize', { protocolVersion: '2099-01-01' })).protocolVersion).toBe(LATEST_PROTOCOL)
    expect((await rpc('initialize', {})).protocolVersion).toBe(LATEST_PROTOCOL)
  })

  it('checks the MCP-Protocol-Version header', async () => {
    const { post } = await start()
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
    const bad = await post(ping, { 'mcp-protocol-version': '1999-01-01' })
    expect(bad.status).toBe(400)
    expect((await bad.json()).error.code).toBe(-32600)
    expect((await post(ping, { 'mcp-protocol-version': '2025-03-26' })).status).toBe(200)
    expect((await post(ping)).status).toBe(200)
  })

  it('answers ping', async () => {
    const { rpc } = await start()
    expect(await rpc('ping')).toEqual({})
  })
})

describe('tools/list', () => {
  it('lists the tools with their schema and read-only hint, never harness\'s own', async () => {
    const { tools, rpc } = await start()
    tools.add({ name: 'qq_group_list', readonly: true, parameters: Schema.object({ keyword: Schema.string() }) })
    tools.add({ name: 'qq_poke' })
    for (const name of HARNESS_TOOLS) tools.add({ name })
    const result = await rpc('tools/list')
    expect(result.tools).toEqual([
      {
        name: 'qq_group_list',
        description: 'qq_group_list 工具',
        inputSchema: { type: 'object', properties: { keyword: { type: 'string' } } },
        annotations: { readOnlyHint: true },
      },
      { name: 'qq_poke', description: 'qq_poke 工具', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false } },
    ])
  })

  it('leaves out the bot account\'s profile tools and Qzone posts by default', async () => {
    const { tools, rpc } = await start()
    for (const name of ['qq_self_avatar_set', 'qq_self_status_set', 'qzone_publish', 'qzone_feeds']) tools.add({ name })
    expect((await rpc('tools/list')).tools.map((tool: any) => tool.name)).toEqual(['qzone_feeds'])
  })

  it('takes include and exclude globs, harness\'s tools staying out', async () => {
    const { tools, rpc } = await start({ include: ['qq_group_*', 'bilibili_?ideo', 'read'], exclude: ['qq_group_mute*'] })
    for (const name of ['qq_group_list', 'qq_group_mute_all', 'qq_poke', 'bilibili_video', 'bilibili_search', 'read']) tools.add({ name })
    expect((await rpc('tools/list')).tools.map((tool: any) => tool.name)).toEqual(['bilibili_video', 'qq_group_list'])
  })

  it('applies new settings at once, without remounting', async () => {
    const e = await start()
    e.tools.add({ name: 'qq_poke' })
    e.tools.add({ name: 'qzone_publish' })
    const handler = e.handler()
    await e.fiber.update({ include: [], exclude: ['qq_poke'], outputLimit: 100000, allowedOrigins: [] })
    expect(e.handler()).toBe(handler)
    expect((await e.rpc('tools/list')).tools.map((tool: any) => tool.name)).toEqual(['qzone_publish'])
  })

  it('accepts a cursor and refuses a malformed one', async () => {
    const { rpc } = await start()
    expect(await rpc('tools/list', { cursor: 'x' })).toEqual({ tools: [] })
    await expect(rpc('tools/list', { cursor: 1 })).rejects.toMatchObject({ code: -32602 })
  })
})

describe('tools/call', () => {
  it('runs a tool for the owner, in a session of its own, with defaults filled in', async () => {
    const { tools, rpc } = await start()
    let seen: { args: unknown; context: ToolContext } | undefined
    tools.add({
      name: 'echo',
      parameters: Schema.object({ text: Schema.string().required(), times: Schema.natural().default(2) }),
      async execute(args, context) {
        seen = { args, context }
        context.progress?.('working')
        return `${args.text}×${args.times}`
      },
    })
    const result = await rpc('tools/call', { name: 'echo', arguments: { text: 'hi' } })
    expect(result).toEqual({ content: [{ type: 'text', text: 'hi×2' }] })
    expect(seen!.args).toMatchObject({ text: 'hi', times: 2 })
    const { session, call, signal } = seen!.context
    expect(session).toMatchObject({ chat: 'mcp:claude-code', byOwner: true })
    expect(session.id).toMatch(/^mcp:\d+$/)
    expect(session.send).toBeUndefined()
    expect(session.workspace).toBeUndefined()
    expect(session.userId).toBeUndefined()
    expect(call).toMatchObject({ name: 'echo', arguments: '{"text":"hi"}' })
    expect(signal.aborted).toBe(false)
  })

  it('turns bad arguments into a tool error the model can read', async () => {
    const { tools, rpc } = await start()
    tools.add({ name: 'echo', parameters: Schema.object({ text: Schema.string().required() }) })
    const result = await rpc('tools/call', { name: 'echo', arguments: { text: 5 } })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(/^参数不对：/)
  })

  it('refuses unknown and withheld tools with -32602', async () => {
    const { tools, rpc } = await start()
    tools.add({ name: 'exec' })
    tools.add({ name: 'qzone_publish' })
    await expect(rpc('tools/call', { name: 'nope' })).rejects.toMatchObject({ code: -32602, message: 'Unknown tool: nope' })
    await expect(rpc('tools/call', { name: 'exec' })).rejects.toMatchObject({ code: -32602 })
    await expect(rpc('tools/call', { name: 'qzone_publish' })).rejects.toMatchObject({ code: -32602 })
    await expect(rpc('tools/call', {})).rejects.toMatchObject({ code: -32602 })
    await expect(rpc('tools/call', { name: 'qzone_publish', arguments: [1] })).rejects.toMatchObject({ code: -32602 })
  })

  it('reports a throwing tool and passes isError through', async () => {
    const { tools, rpc } = await start()
    tools.add({ name: 'boom', execute: async () => { throw new Error('kaput') } })
    tools.add({ name: 'refuse', execute: async () => ({ content: '只有主人可以', isError: true }) })
    tools.add({ name: 'empty', execute: async () => ({ content: [] }) })
    expect(await rpc('tools/call', { name: 'boom' })).toEqual({ content: [{ type: 'text', text: '出错了：kaput' }], isError: true })
    expect(await rpc('tools/call', { name: 'refuse' })).toEqual({ content: [{ type: 'text', text: '只有主人可以' }], isError: true })
    expect(await rpc('tools/call', { name: 'empty' })).toEqual({ content: [{ type: 'text', text: '（工具没有返回内容）' }] })
  })

  it('stops a tool at its timeout', async () => {
    const { tools, rpc } = await start()
    let aborted: AbortSignal | undefined
    tools.add({
      name: 'slow',
      timeout: 50,
      execute: (_, { signal }) => {
        aborted = signal
        return new Promise(() => {})
      },
    })
    const result = await rpc('tools/call', { name: 'slow' })
    expect(result).toEqual({ content: [{ type: 'text', text: '超时：0 秒内没有完成' }], isError: true })
    expect(aborted!.aborted).toBe(true)
  })

  it('cancels a tool when the client goes away', async () => {
    const { tools, request } = await start()
    let signal: AbortSignal | undefined
    tools.add({
      name: 'slow',
      execute: (_, context) => {
        signal = context.signal
        return new Promise(() => {})
      },
    })
    const controller = new AbortController()
    const pending = request({
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-webui-token': TOKEN },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slow' } }),
    })
    await new Promise(resolve => setTimeout(resolve, 20))
    controller.abort()
    const body = await (await pending).json()
    expect(signal!.aborted).toBe(true)
    expect(body.result).toEqual({ content: [{ type: 'text', text: '已取消' }], isError: true })
  })

  it('sends images inline: data URLs, bytes and downloaded links', async () => {
    server = createServer((req, res) => {
      if (req.url === '/a.png') res.writeHead(200, { 'content-type': 'image/png' }).end(PNG)
      else if (req.url === '/untyped') res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(PNG)
      else if (req.url === '/page') res.writeHead(200, { 'content-type': 'text/html' }).end('<html></html>')
      else res.writeHead(404).end()
    })
    await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const { tools, rpc } = await start()
    tools.add({
      name: 'pictures',
      execute: async () => ({
        content: [
          { type: 'text', text: '看图' },
          { type: 'image', url: `data:image/png;base64,${PNG.toString('base64')}` },
          { type: 'image', data: new Uint8Array(PNG) },
          { type: 'image', url: `${origin}/a.png` },
          { type: 'image', url: `${origin}/untyped` },
          { type: 'image', url: `${origin}/missing.png` },
          { type: 'image', url: `${origin}/page` },
          { type: 'image', url: 'file:///etc/passwd' },
        ],
      }),
    })
    const { content } = await rpc('tools/call', { name: 'pictures' })
    const image = { type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }
    expect(content.slice(0, 5)).toEqual([{ type: 'text', text: '看图' }, image, image, image, image])
    expect(content[5].text).toBe(`[图片：${origin}/missing.png（没能下载：HTTP 404）]`)
    expect(content[6].text).toBe(`[图片：${origin}/page（没能下载：不是图片（text/html））]`)
    expect(content[7]).toEqual({ type: 'text', text: '[图片：file:///etc/passwd]' })
  })

  it('cuts long text to the output limit', async () => {
    const { tools, rpc } = await start({ outputLimit: 1000 })
    tools.add({ name: 'long', execute: async () => 'x'.repeat(5000) })
    const { content } = await rpc('tools/call', { name: 'long' })
    expect(content[0].text).toBe('x'.repeat(1000))
    expect(content[1].text).toContain('共 5000 字，只给出前 1000 字')
  })
})

describe('JSON-RPC and HTTP', () => {
  it('answers malformed messages with the right codes', async () => {
    const { post } = await start()
    const parse = await post('{nope')
    expect(parse.status).toBe(400)
    expect((await parse.json()).error).toMatchObject({ code: -32700 })
    const invalid = await post({ id: 1, method: 'ping' })
    expect(invalid.status).toBe(400)
    expect((await invalid.json())).toMatchObject({ id: null, error: { code: -32600 } })
    const batch = await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }])
    expect(batch.status).toBe(400)
    expect((await batch.json()).error.code).toBe(-32600)
    const nullId = await post({ jsonrpc: '2.0', id: null, method: 'ping' })
    expect(nullId.status).toBe(400)
    const unknown = await post({ jsonrpc: '2.0', id: 7, method: 'resources/list' })
    expect(unknown.status).toBe(200)
    expect(await unknown.json()).toEqual({ jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'Method not found: resources/list' } })
    const params = await post({ jsonrpc: '2.0', id: 8, method: 'tools/list', params: [1] })
    expect((await params.json()).error.code).toBe(-32602)
  })

  it('accepts notifications and responses with 202 and no body', async () => {
    const { post } = await start()
    for (const message of [
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } },
      { jsonrpc: '2.0', id: 3, result: {} },
    ]) {
      const response = await post(message)
      expect(response.status).toBe(202)
      expect(await response.text()).toBe('')
    }
  })

  it('takes POST only', async () => {
    const { request } = await start()
    for (const method of ['GET', 'DELETE', 'PUT']) {
      const response = await request({ method, headers: { 'x-webui-token': TOKEN } })
      expect(response.status).toBe(405)
      expect(response.headers.get('allow')).toBe('POST')
    }
    expect((await request({ method: 'POST', path: '/api/mcp/other', headers: { 'x-webui-token': TOKEN } })).status).toBe(404)
  })

  it('checks Origin: the WebUI\'s own and allowed ones pass, others are refused', async () => {
    const { post } = await start({ allowedOrigins: ['http://localhost:6274/'] })
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
    expect((await post(ping, { origin: 'https://evil.example' })).status).toBe(403)
    expect((await post(ping, { origin: 'null' })).status).toBe(403)
    expect((await post(ping, { origin: BASE })).status).toBe(200)
    expect((await post(ping, { origin: 'http://localhost:6274' })).status).toBe(200)
    expect((await post(ping, { origin: 'http://bot.example', 'x-forwarded-host': 'bot.example' })).status).toBe(200)
  })

  it('wants the login in the header, unless the gateway took it', async () => {
    const { request } = await start()
    const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }
    const refused = await request({ ...init, path: `/api/mcp?token=${TOKEN}` })
    expect(refused.status).toBe(401)
    process.env.LLBOT_GATEWAY_SECRET = 'secret'
    expect((await request(init)).status).toBe(200)
  })

  it('wants JSON and a body under the limit', async () => {
    const { post, request } = await start()
    expect((await post('{}', { 'content-type': 'text/plain' })).status).toBe(415)
    const big = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(BODY_LIMIT) } })
    expect((await post(big)).status).toBe(413)
    // No Content-Length: counted while read
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(big))
        controller.close()
      },
    })
    const streamed = await request({ method: 'POST', headers: { 'content-type': 'application/json', 'x-webui-token': TOKEN }, body: stream, duplex: 'half' } as RequestInit)
    expect(streamed.status).toBe(413)
  })

  it('mounts behind the WebUI login, not as a public route', async () => {
    const { webui } = await start()
    expect(webui.routes.get('/api/mcp')?.public).toBe(false)
  })
})
