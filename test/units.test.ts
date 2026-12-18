import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { dataUrlImage, sniffImage, truncateText } from '../src/content.js'
import { globToRegExp, toolFilter, DEFAULT_EXCLUDE } from '../src/filter.js'
import { clientName } from '../src/http.js'
import { downloadImage } from '../src/image.js'

describe('filter', () => {
  it('matches globs literally apart from * and ?', () => {
    expect(globToRegExp('qq_group_*').test('qq_group_list')).toBe(true)
    expect(globToRegExp('qq.group').test('qqxgroup')).toBe(false)
    expect(globToRegExp('a?c').test('abc')).toBe(true)
    expect(globToRegExp('a?c').test('abbc')).toBe(false)
    expect(globToRegExp('QQ_*').test('qq_poke')).toBe(false)
  })

  it('applies include, then exclude, harness\'s tools always out', () => {
    const allow = toolFilter({ include: [], exclude: DEFAULT_EXCLUDE })
    expect(allow('qq_poke')).toBe(true)
    expect(allow('qq_self_profile_set')).toBe(false)
    expect(allow('qzone_publish')).toBe(false)
    expect(allow('bot_send')).toBe(false)
    expect(toolFilter({ include: ['bot_*'], exclude: [] })('bot_send')).toBe(false)
    expect(toolFilter({ include: ['  '], exclude: [''] })('qq_poke')).toBe(true)
  })
})

describe('client name', () => {
  it('takes the product of the User-Agent, cleaned', () => {
    expect(clientName('claude-code/2.1.0 (external, cli)')).toBe('claude-code')
    expect(clientName('node')).toBe('node')
    expect(clientName('a/b#c d')).toBe('a')
    expect(clientName('#!x')).toBe('x')
    expect(clientName('')).toBe('client')
    expect(clientName(null)).toBe('client')
    expect(clientName('x'.repeat(80))).toHaveLength(32)
  })
})

describe('images', () => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex')

  it('sniffs image types', () => {
    expect(sniffImage(png)).toBe('image/png')
    expect(sniffImage(Buffer.from('ffd8ffe0', 'hex'))).toBe('image/jpeg')
    expect(sniffImage(Buffer.from('GIF89a'))).toBe('image/gif')
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('image/svg+xml')
    expect(sniffImage(Buffer.from('hello'))).toBeUndefined()
  })

  it('reads data URLs, base64 or not', () => {
    expect(dataUrlImage(`data:image/png;base64,${png.toString('base64')}`)).toEqual({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' })
    expect(dataUrlImage(`data:;base64,${png.toString('base64')}`)).toMatchObject({ mimeType: 'image/png' })
    expect(dataUrlImage('data:image/svg+xml,%3Csvg%2F%3E')).toEqual({ type: 'image', data: Buffer.from('<svg/>').toString('base64'), mimeType: 'image/svg+xml' })
    expect(dataUrlImage('data:text/plain,hello')).toBe('内容不是能识别的图片')
    expect(dataUrlImage('data:nothing')).toBe('不是有效的 data: 地址')
  })

  it('refuses downloads over the size limit', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/big') res.writeHead(200, { 'content-type': 'image/png', 'content-length': '20' }).end(Buffer.alloc(20))
      else {
        res.writeHead(200, { 'content-type': 'image/png' })
        res.write(Buffer.alloc(10))
        res.end(Buffer.alloc(10))
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    try {
      const signal = new AbortController().signal
      await expect(downloadImage(fetch, `${origin}/big`, signal, 10)).rejects.toThrow('图片超过')
      await expect(downloadImage(fetch, `${origin}/chunked`, signal, 10)).rejects.toThrow('图片超过')
      await expect(downloadImage(fetch, `${origin}/chunked`, signal, 100)).resolves.toMatchObject({ mime: 'image/png' })
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  })
})

describe('truncation', () => {
  it('keeps images and cuts across text blocks', () => {
    const image = { type: 'image' as const, data: 'x', mimeType: 'image/png' }
    const out = truncateText([{ type: 'text', text: 'abcdef' }, image, { type: 'text', text: 'ghij' }, { type: 'text', text: 'k' }], 8)
    expect(out.slice(0, 3)).toEqual([{ type: 'text', text: 'abcdef' }, image, { type: 'text', text: 'gh' }])
    expect(out).toHaveLength(4)
    expect((out[3] as { text: string }).text).toContain('共 11 字')
    const short = [{ type: 'text' as const, text: 'abc' }]
    expect(truncateText(short, 8)).toBe(short)
  })
})
