import type { ToolCall, ToolContext, ToolDefinition, ToolResult, ToolSession } from './types.js'

// Running one call of a tool for an MCP client: arguments checked against its Schema, a timeout, cancellation when the
// client goes away. No policies and no approval: the caller is the owner, and the MCP client asks them itself.

export const DEFAULT_TIMEOUT = 60_000

export const fail = (content: string): ToolResult => ({ content, isError: true })

export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error)

export interface RunOptions {
  session: ToolSession
  call: ToolCall
  /** Aborted when the client goes away */
  signal: AbortSignal
  progress?(text: string): void
}

export async function runTool(def: ToolDefinition, rawArgs: unknown, options: RunOptions): Promise<ToolResult | string> {
  let args: unknown
  try {
    args = def.parameters(rawArgs ?? {})
  } catch (error) {
    return fail(`参数不对：${errorText(error)}`)
  }
  const outer = options.signal
  if (outer.aborted) return fail('已取消')
  const controller = new AbortController()
  const timeout = def.timeout ?? DEFAULT_TIMEOUT
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort!: () => void
  const stopped = new Promise<ToolResult>((resolve) => {
    onAbort = () => {
      controller.abort(outer.reason)
      resolve(fail('已取消'))
    }
    outer.addEventListener('abort', onAbort, { once: true })
    timer = setTimeout(() => {
      controller.abort(new Error('timeout'))
      resolve(fail(`超时：${Math.round(timeout / 1000)} 秒内没有完成`))
    }, timeout)
  })
  const context: ToolContext = {
    session: options.session,
    call: options.call,
    signal: controller.signal,
    // Some tools report progress unconditionally, as harness always takes it
    progress: options.progress ?? (() => {}),
  }
  try {
    const running = Promise.resolve().then(() => def.execute(args, context))
    running.catch(() => {})
    return await Promise.race([running, stopped])
  } catch (error) {
    return fail(`出错了：${errorText(error)}`)
  } finally {
    clearTimeout(timer)
    outer.removeEventListener('abort', onAbort)
  }
}
