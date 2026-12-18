import type { Schema } from '@luckylillia-dev/plugin-sdk'

// The AI tools registry, `ctx.tools`: the Bot core's builtin:tools on newer Bots, harness's own on older ones (the
// same API). The published plugin SDK has no types for it yet, so the part this plugin uses is mirrored here from the
// SDK's tools.ts, without a `declare module` that would clash with the SDK's once it has them.

export type ToolContentPart =
  | { type: 'text'; text: string }
  /** An http(s) or data: URL */
  | { type: 'image'; url: string }
  /** The type is read from the bytes when left out */
  | { type: 'image'; data: ArrayBuffer | Uint8Array; mime?: string }

export interface ToolResult {
  content: string | ToolContentPart[]
  details?: unknown
  isError?: boolean
}

/** What a model is sent of a tool */
export interface ToolSpec {
  name: string
  description: string
  /** JSON Schema of the arguments, an object */
  parameters: Record<string, unknown>
}

export interface ToolCall {
  id: string
  name: string
  arguments: string
}

/** Who a tool runs for: only `chat` is always there */
export interface ToolSession {
  readonly id?: string
  /** `<platform>:<selfId>/<channelId>` for a chat; here `mcp:<client>` */
  readonly chat: string
  readonly workspace?: string
  readonly byOwner?: boolean
  readonly userId?: string
  send?(text: string): Promise<void>
}

export interface ToolContext {
  session: ToolSession
  call?: ToolCall
  signal: AbortSignal
  progress?(text: string): void
}

export interface ToolDefinition<A = any> {
  name: string
  description: string
  parameters: Schema<any, A>
  policy?: 'allow' | 'ask' | 'deny'
  readonly?: boolean
  /** Milliseconds, default 60 seconds */
  timeout?: number
  execute(args: A, context: ToolContext): Promise<ToolResult | string> | ToolResult | string
}

export interface Tools {
  list(filter?: (tool: ToolDefinition) => boolean): ToolDefinition[]
  get(name: string): ToolDefinition | undefined
  specs(filter?: (tool: ToolDefinition) => boolean): ToolSpec[]
}
