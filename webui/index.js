// Plain ES module, no build step: React and the SDK come from the WebUI's import map.
import { createElement as h, useState } from 'react'
import { SchemaForm, usePluginContext } from '@luckylillia-dev/plugin-sdk/webui'

const MCP_PATH = '/api/mcp'
const SERVER_NAME = 'lillia'

/** The endpoint as a client outside the browser reaches it: under /i/<instance>/ behind the instance manager */
function endpointOf(ctx) {
  const path = typeof ctx.url === 'function' ? ctx.url(MCP_PATH) : MCP_PATH
  return new URL(path, window.location.origin).href
}

/** The WebUI login this browser holds (the password's SHA-256), read from the URL the WebUI makes for links */
function tokenOf(ctx) {
  try {
    return new URL(ctx.authUrl(MCP_PATH), window.location.origin).searchParams.get('token') || ''
  } catch {
    return ''
  }
}

const commandOf = (url, token) => `claude mcp add --transport http ${SERVER_NAME} ${url} --header "X-Webui-Token: ${token}"`

/** navigator.clipboard needs https or localhost; a LAN address over http gets the old way */
async function copyText(text) {
  if (window.isSecureContext && navigator.clipboard) {
    await navigator.clipboard.writeText(text)
    return
  }
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.appendChild(area)
  area.select()
  try {
    if (!document.execCommand('copy')) throw new Error('浏览器不让复制')
  } finally {
    area.remove()
  }
}

const codeStyle = {
  display: 'block',
  padding: '10px 12px',
  borderRadius: 8,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 12,
  lineHeight: 1.6,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
  userSelect: 'all',
}

function ConnectCard() {
  const ctx = usePluginContext()
  const [shown, setShown] = useState(false)
  const url = endpointOf(ctx)
  const token = tokenOf(ctx)
  const copy = async () => {
    try {
      await copyText(commandOf(url, token))
      ctx.toast('已复制命令')
    } catch (error) {
      ctx.toast(`复制失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    }
  }
  return h('div', { className: 'bg-theme-item', style: { padding: 14, borderRadius: 12, display: 'flex', flexDirection: 'column', gap: 10 } },
    h('div', { className: 'text-sm font-medium text-theme' }, '接入 Claude Code'),
    h('div', { className: 'text-xs text-theme-muted' },
      '在装了 Claude Code 的电脑上运行这条命令。请求头里是 WebUI 密码的哈希，等同于 WebUI 管理员权限，'
      + '不要发给别人；改了 WebUI 密码后要删掉重新添加（claude mcp remove ' + SERVER_NAME + '）。'),
    h('code', { className: 'text-theme', style: { ...codeStyle, background: 'var(--fill-quiet, rgba(127,127,127,0.12))' } },
      commandOf(url, shown ? token : '•'.repeat(16))),
    h('div', { className: 'flex items-center gap-3 flex-wrap' },
      h('button', { type: 'button', className: 'btn-glass text-xs', onClick: copy, disabled: !token }, '复制命令'),
      h('button', { type: 'button', className: 'btn-glass text-xs', onClick: () => setShown(!shown), disabled: !token }, shown ? '隐藏哈希' : '显示哈希'),
      h('span', { className: 'text-xs text-theme-muted' }, `地址：${url}`)),
    token ? null : h('div', { className: 'text-xs text-red-500' }, '没读到这个浏览器的 WebUI 登录，刷新页面后再试'))
}

function Editor({ value, onChange, schema, errors }) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
    h(ConnectCard),
    h(SchemaForm, { schema, value, onChange, errors }))
}

export default function (ctx) {
  ctx.config(Editor)
}
