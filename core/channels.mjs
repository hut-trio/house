// 通道层：每只 agent 从哪儿说话。
// 通道是插件——内置两个（网页 / stdio），别的（QQ、抖音、微信）按同一份契约接进来。
//
// ┌─ 通道契约 ────────────────────────────────────────────┐
// │ type        通道类型名（配置里 channels.<名>.type）      │
// │ start(ctx)  启动；ctx = { house, config, agent }       │
// │ stop()      收尾                                           │
// │ describe()  给状态页用的一行说明                            │
// │                                                            │
// │ 通道只负责收发；往外说的话一律经过 core/deliver.mjs。      │
// │ 网页长什么样不在这里——在 ui/web/（模板 / 样式 / 脚本）。  │
// └──────────────────────────────────────────────────────┘

import { createServer } from 'node:http'
import { inventory } from './memory.mjs'
import { converse } from './converse.mjs'
import { loadHistory } from './history.mjs'
import { renderPage } from '../ui/web/render.mjs'

export const CONTRACT_DOC = 'docs/adapters.md'

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(new Error('正文太大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj, null, 2))
}

/** 内置：网页。既是最低配的入口，也是界面的参考实现；页面本身在 ui/web/。 */
const builtinWeb = {
  type: 'builtin-web',
  describe: () => '网页入口（能说话 + 状态页）',
  async start({ house, config, agent }) {
    const port = config.port ?? house.house.port
    const server = createServer(async (req, res) => {
      const url = new URL(req.url, `http://${req.headers.host ?? '127.0.0.1'}`)

      try {
        if (req.method === 'GET' && url.pathname === '/') {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          res.end(renderPage(house, agent))
          return
        }

        if (req.method === 'GET' && url.pathname === '/api/status') {
          json(res, 200, { house: house.house.name, ...inventory(house) })
          return
        }

        if (req.method === 'GET' && url.pathname === '/api/history') {
          const rows = loadHistory(house, agent, 'web', { maxTurns: 10 })
          json(res, 200, { ok: true, turns: rows.map((r) => ({ at: r.at, user: r.user, reply: r.reply })) })
          return
        }

        if (req.method === 'POST' && url.pathname === '/api/say') {
          const raw = await readBody(req)
          let text = ''
          try {
            text = JSON.parse(raw || '{}').text ?? ''
          } catch {
            return json(res, 400, { ok: false, error: '正文不是合法 JSON' })
          }
          if (!String(text).trim()) return json(res, 400, { ok: false, error: '说点什么' })
          try {
            const result = await converse(house, agent, text, { channel: 'web' })
            return json(res, 200, { ok: true, ...result })
          } catch (e) {
            return json(res, 502, { ok: false, error: e.message })
          }
        }

        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('not found')
      } catch (e) {
        json(res, 500, { ok: false, error: e.message })
      }
    })

    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })

    return { port, server }
  },
}

/** 内置：stdio。给命令行 / 脚本 / 别的程序当入口。 */
const stdioChannel = {
  type: 'stdio',
  describe: () => '标准输入输出（命令行）',
  async start() {
    return {}
  },
}

export const BUILTINS = {
  'builtin-web': builtinWeb,
  stdio: stdioChannel,
}

export function resolveChannel(house, name) {
  const cfg = house.channels[name]
  if (!cfg) throw new Error(`配置里没有通道 "${name}"`)
  const impl = BUILTINS[cfg.type]
  if (!impl) {
    throw new Error(`通道 "${name}" 的类型 "${cfg.type}" 没有实现——按 ${CONTRACT_DOC} 接一个适配器`)
  }
  return impl
}

export function describeChannels(house) {
  return Object.entries(house.channels).map(([name, cfg]) => {
    const impl = BUILTINS[cfg.type]
    return {
      name,
      type: cfg.type,
      status: impl ? 'builtin' : 'missing-adapter',
      detail: impl ? impl.describe() : `缺适配器：${cfg.type}`,
    }
  })
}

