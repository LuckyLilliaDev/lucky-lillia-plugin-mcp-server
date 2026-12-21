import { createRequire } from 'node:module'
import { Context } from '@luckylillia-dev/plugin-sdk'
import { Config, normalizeConfig } from './config.js'
import { toolFilter } from './filter.js'
import { createHandler, MCP_PATH } from './http.js'
import { downloadImage } from './image.js'
import { createMcpServer } from './protocol.js'
import type { Tools } from './types.js'

export { Config } from './config.js'
export { HARNESS_TOOLS, DEFAULT_EXCLUDE } from './filter.js'
export { MCP_PATH } from './http.js'
export { PROTOCOL_VERSIONS } from './protocol.js'

export const name = 'mcp-server'
// Keep llbot.service.required in package.json the same
export const inject = ['tools', 'webuiServer']

const pkg = createRequire(import.meta.url)('../package.json') as { version: string }

export const INSTRUCTIONS = [
  '这些工具作用在主人的 QQ 机器人上，以主人身份执行：发消息、改群设置这类操作会真的生效。',
  '这里没有“当前聊天”：要指定群或人的工具，请传 groupId（群号）或 userId（QQ 号）。',
  '需要 harness 开发区的参数（本地文件路径、保存到开发区）在这里用不了，图片请给 http(s) 地址。',
  '查聊天记录（chat_log_*）时请给 bot 参数：机器人 sid（如 qq:123456），或 * 查全部机器人。',
].join('\n')

/**
 * Set by the instance manager for the instances behind its gateway (src/main/manager/protocol.ts of the Bot): the
 * gateway checks the login there and drops the header
 */
const GATEWAY_SECRET_ENV = 'LLBOT_GATEWAY_SECRET'

export function apply(ctx: Context, config: Config) {
  const state = { current: normalizeConfig(config) }
  // Settings apply to the next request, without a restart
  ctx.on('internal/update', (next: Config) => {
    state.current = normalizeConfig(next)
  })
  const logger = ctx.logger('mcp-server')

  const server = createMcpServer({
    info: { name: 'luckylillia', title: 'LuckyLillia Bot', version: pkg.version },
    instructions: INSTRUCTIONS,
    tools: () => ctx.get('tools') as Tools | undefined,
    filter: () => toolFilter(state.current),
    outputLimit: () => state.current.outputLimit,
    fetchImage: (url, signal) => {
      const http = ctx.get('std:http')
      if (!http) throw new Error('没有 std:http 服务')
      return downloadImage(
        (target, init) => http(target, {
          headers: init?.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : (init?.headers as Record<string, string> | undefined),
          redirect: init?.redirect,
          signal: init?.signal ?? undefined,
        }),
        url,
        signal,
      )
    },
    logger: { info: text => logger.info(text), debug: text => logger.debug(text) },
  })

  ctx.webuiServer.route(MCP_PATH, createHandler({
    handle: server.handle,
    allowedOrigins: () => state.current.allowedOrigins,
    behindGateway: () => !!process.env[GATEWAY_SECRET_ENV],
  }))
  logger.info(`MCP 服务已就绪：POST ${MCP_PATH}，用 WebUI 的登录鉴权`)
}
