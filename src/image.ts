import { sniffImage, type FetchedImage } from './content.js'

// Images a tool gives as http(s) links are downloaded and sent inline: an MCP client cannot be expected to fetch them,
// and QQ's image links refuse other sites and expire.

export const IMAGE_LIMIT = 8 * 1024 * 1024
export const IMAGE_TIMEOUT = 15_000

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export async function downloadImage(fetch: Fetch, url: string, signal: AbortSignal, limit = IMAGE_LIMIT, timeout = IMAGE_TIMEOUT): Promise<FetchedImage> {
  const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]), redirect: 'follow' })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`HTTP ${response.status}`)
  }
  const length = Number(response.headers.get('content-length'))
  if (Number.isFinite(length) && length > limit) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`图片超过 ${Math.round(limit / 1024 / 1024)} MB`)
  }
  const chunks: Uint8Array[] = []
  let size = 0
  if (response.body) {
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel().catch(() => {})
        throw new Error(`图片超过 ${Math.round(limit / 1024 / 1024)} MB`)
      }
      chunks.push(value)
    }
  }
  const data = new Uint8Array(Buffer.concat(chunks))
  const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const mime = type.startsWith('image/') ? type : sniffImage(data)
  if (!mime) throw new Error(`不是图片（${type || '类型未知'}）`)
  return { data, mime }
}
