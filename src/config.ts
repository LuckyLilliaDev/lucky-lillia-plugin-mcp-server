import { Schema } from '@luckylillia-dev/plugin-sdk'
import { DEFAULT_EXCLUDE } from './filter.js'

export interface Config {
  include: string[]
  exclude: string[]
  outputLimit: number
  allowedOrigins: string[]
}

export const DEFAULT_OUTPUT_LIMIT = 100_000

// The WebUI makes the settings form of it
export const Config: Schema<Config> = Schema.object({
  include: Schema.array(String).default([]).description(
    '只开放这些工具：工具名，可用 * 和 ? 通配（如 `qq_group_*`）。留空表示开放全部。harness 自带的工具（read、exec、bot_send 等）'
    + '只能在 harness 自己的会话里用，无论怎么设置都不开放。',
  ),
  exclude: Schema.array(String).default([...DEFAULT_EXCLUDE]).description(
    '不开放这些工具，优先于上一项；写法同上。默认不开放改机器人账号资料（`qq_self_*`）和发 QQ 空间说说（`qzone_publish`）。',
  ),
  outputLimit: Schema.natural().min(1000).default(DEFAULT_OUTPUT_LIMIT).description('一次工具结果最多给客户端多少字，超出部分截断'),
  allowedOrigins: Schema.array(String).default([]).description(
    '除 WebUI 自己的地址外，还允许哪些网页来源（Origin）调用，如 MCP Inspector 的 `http://localhost:6274`。'
    + 'Claude Code 等命令行客户端不发 Origin，不用填。',
  ),
}).description(
  'MCP 地址：`http://<WebUI 地址>/i/<实例名>/api/mcp`（用实例管理器时，默认实例名是 default），'
  + '或者 `http://<WebUI 地址>/api/mcp`（不用实例管理器时）。只接受 POST，用 WebUI 的登录鉴权：'
  + '请求头 `X-Webui-Token` 写 WebUI 密码的 SHA-256：密码按 UTF-8 编码算 SHA-256，64 位小写十六进制，不加盐，'
  + '如 `printf %s \'你的密码\' | sha256sum`（不要用 echo，会多一个换行；PowerShell、Node 的算法见上方“接入 Claude Code”）。'
  + '插件设置页上的命令已自动填好。Token 填错也算一次密码错误，连续错 4 次 WebUI 锁定 1 小时。例如 Claude Code：'
  + '`claude mcp add --transport http lillia http://<WebUI 地址>/i/default/api/mcp --header "X-Webui-Token: <哈希>"`。'
  + '这个值等同于 WebUI 管理员权限，只给自己的客户端用；改了 WebUI 密码要重新配置。调用者按机器人主人对待。',
)

export function normalizeConfig(config: Partial<Config> | undefined): Config {
  return {
    include: Array.isArray(config?.include) ? config.include.filter(item => typeof item === 'string') : [],
    exclude: Array.isArray(config?.exclude) ? config.exclude.filter(item => typeof item === 'string') : [...DEFAULT_EXCLUDE],
    outputLimit: typeof config?.outputLimit === 'number' && config.outputLimit >= 1000 ? config.outputLimit : DEFAULT_OUTPUT_LIMIT,
    allowedOrigins: Array.isArray(config?.allowedOrigins) ? config.allowedOrigins.filter(item => typeof item === 'string') : [],
  }
}
