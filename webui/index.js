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

/** Working out the token by hand: the WebUI keeps sha256(UTF-8 password) as lowercase hex, unsalted */
const HASH_COMMANDS = [
  ['Linux / Git Bash', "printf %s '你的密码' | sha256sum"],
  ['macOS', "printf %s '你的密码' | shasum -a 256"],
  ['PowerShell', "-join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes('你的密码')) | ForEach-Object { $_.ToString('x2') })"],
  ['Node.js', `node -e "console.log(require('crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" '你的密码'`],
]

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

function TokenHelp() {
  return h('details', { className: 'text-xs text-theme-muted' },
    h('summary', { style: { cursor: 'pointer' } }, 'Token 是怎么来的？自己计算'),
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 } },
      h('div', null,
        'Token 就是 WebUI 密码的 SHA-256：密码按 UTF-8 编码后算 SHA-256，写成 64 位小写十六进制，不加盐。'
        + '上面的命令已经用这个浏览器的登录自动填好，一般不用自己算；要在别处配置（脚本、其他 MCP 客户端）时可以这样算，把“你的密码”换成 WebUI 密码：'),
      ...HASH_COMMANDS.map(([label, command]) => h('div', { key: label },
        h('div', { style: { marginBottom: 4 } }, label),
        h('code', { className: 'text-theme', style: { ...codeStyle, background: 'var(--fill-quiet, rgba(127,127,127,0.12))' } }, command))),
      h('div', null,
        '注意：不要用 echo，它会在末尾多一个换行，算出来就不对了；算好后可以点上面的“显示哈希”对照。'
        + 'Token 填错也算一次密码错误，连续错 4 次 WebUI 会锁定 1 小时。改了 WebUI 密码，Token 也跟着变，要重新添加。')))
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
    token ? null : h('div', { className: 'text-xs text-red-500' }, '没读到这个浏览器的 WebUI 登录，刷新页面后再试'),
    h(TokenHelp))
}

function Editor({ value, onChange, schema, errors }) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
    h(ConnectCard),
    h(SchemaForm, { schema, value, onChange, errors }))
}

export default function (ctx) {
  ctx.config(Editor)
}
