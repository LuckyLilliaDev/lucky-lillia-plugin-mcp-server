import type { ToolContentPart, ToolResult } from './types.js'

// A tool's result as MCP content: text blocks and base64 images.

export interface McpText { type: 'text'; text: string }
export interface McpImage { type: 'image'; data: string; mimeType: string }
export type McpContent = McpText | McpImage

export interface McpToolResult {
  content: McpContent[]
  isError?: boolean
}

export interface FetchedImage { data: Uint8Array; mime: string }

export interface ContentOptions {
  /** Characters of text the client gets at most, over all text blocks */
  limit: number
  /** Downloads an http(s) image; throws when it cannot */
  fetchImage?(url: string, signal: AbortSignal): Promise<FetchedImage>
  signal: AbortSignal
}

export const EMPTY_RESULT = '（工具没有返回内容）'

/** The image type of some bytes, or undefined when they are no image we know */
export function sniffImage(bytes: Uint8Array): string | undefined {
  const at = (offset: number, ...values: number[]) => values.every((value, index) => bytes[offset + index] === value)
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp'
  if (at(0, 0x42, 0x4d)) return 'image/bmp'
  const head = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart()
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml'
}

const toBytes = (data: ArrayBuffer | Uint8Array) => data instanceof Uint8Array ? data : new Uint8Array(data)
const base64 = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')

/** `data:[<type>][;base64],<data>` as an MCP image, or a reason it is none */
export function dataUrlImage(url: string): McpImage | string {
  const match = /^data:([^,;]*)((?:;[^,;]*)*),(.*)$/s.exec(url)
  if (!match) return '不是有效的 data: 地址'
  const [, type, flags, payload] = match
  let bytes: Uint8Array
  try {
    bytes = flags.split(';').includes('base64')
      ? new Uint8Array(Buffer.from(payload.replace(/\s+/g, ''), 'base64'))
      : new Uint8Array(Buffer.from(decodeURIComponent(payload), 'utf8'))
  } catch {
    return 'data: 地址的内容无法解码'
  }
  const mime = type.trim().toLowerCase().startsWith('image/') ? type.trim().toLowerCase() : sniffImage(bytes)
  if (!mime) return '内容不是能识别的图片'
  return { type: 'image', data: base64(bytes), mimeType: mime }
}

async function imageOf(part: Extract<ToolContentPart, { type: 'image' }>, options: ContentOptions): Promise<McpContent> {
  if ('data' in part) {
    const bytes = toBytes(part.data)
    const mime = part.mime?.toLowerCase().startsWith('image/') ? part.mime.toLowerCase() : sniffImage(bytes)
    if (!mime) return { type: 'text', text: `[图片：无法识别的格式，${bytes.byteLength} 字节]` }
    return { type: 'image', data: base64(bytes), mimeType: mime }
  }
  const url = String(part.url ?? '')
  if (url.startsWith('data:')) {
    const image = dataUrlImage(url)
    return typeof image === 'string' ? { type: 'text', text: `[图片：${image}]` } : image
  }
  if (/^https?:\/\//i.test(url) && options.fetchImage) {
    try {
      const { data, mime } = await options.fetchImage(url, options.signal)
      return { type: 'image', data: base64(data), mimeType: mime }
    } catch (error) {
      return { type: 'text', text: `[图片：${url}（没能下载：${error instanceof Error ? error.message : String(error)}）]` }
    }
  }
  return { type: 'text', text: `[图片：${url}]` }
}

/** Cuts the text blocks to `limit` characters in all, saying so; images stay */
export function truncateText(content: McpContent[], limit: number): McpContent[] {
  const total = content.reduce((sum, block) => sum + (block.type === 'text' ? block.text.length : 0), 0)
  if (total <= limit) return content
  let budget = limit
  const out: McpContent[] = []
  for (const block of content) {
    if (block.type !== 'text') {
      out.push(block)
      continue
    }
    if (budget <= 0) continue
    out.push(block.text.length <= budget ? block : { type: 'text', text: block.text.slice(0, budget) })
    budget -= block.text.length
  }
  out.push({ type: 'text', text: `\n…（结果过长，已截断：共 ${total} 字，只给出前 ${limit} 字）` })
  return out
}

export async function toMcpResult(result: ToolResult | string | undefined | null, options: ContentOptions): Promise<McpToolResult> {
  const isError = typeof result === 'object' && result?.isError === true
  const raw = typeof result === 'string' ? result : result?.content
  let content: McpContent[] = []
  if (typeof raw === 'string') {
    if (raw) content.push({ type: 'text', text: raw })
  } else if (Array.isArray(raw)) {
    for (const part of raw) {
      if (!part || typeof part !== 'object') continue
      if (part.type === 'text') {
        if (typeof part.text === 'string' && part.text) content.push({ type: 'text', text: part.text })
      } else if (part.type === 'image') {
        content.push(await imageOf(part, options))
      }
    }
  }
  if (!content.length) content.push({ type: 'text', text: EMPTY_RESULT })
  content = truncateText(content, options.limit)
  return isError ? { content, isError: true } : { content }
}
