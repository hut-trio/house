#!/usr/bin/env node
// QQ 通道适配器（示例）：OneBot v11（NapCat）↔ 小屋内核。
//
// 边界（照 docs/adapters.md 的四条硬规矩）：
//   1. 只走文本边界 —— 入站 spawn 内核 CLI（node core/boot.mjs say），出站 HTTP 调 NapCat；
//      不 import core/ 里任何模块，不认识 house 对象的内部结构。
//   2. 不吞错 —— 内核起了但返回失败、HTTP 发不出去，都往 stderr 说清楚，退出码非 0。
//   3. 幂等 —— 同一条 message_id 只处理一次（进程内 LRU，10 分钟）。
//   4. 不碰别人的抽屉 —— 写记忆是内核的事，这里只搬文本。
//
// 出口闸不在这个文件里：内核 core/deliver.mjs 是唯一出口，适配器只发内核给它的文本。
//
// 用法：
//   node adapters/qq/index.mjs --dry                      # 只打印收发的一段文本，不连账号
//   node adapters/qq/index.mjs --dry --text "你好"        # 换一句模拟收到的
//   node adapters/qq/index.mjs --napcat http://127.0.0.1:3000 --group 123456 --live
//   node adapters/qq/index.mjs --napcat http://127.0.0.1:3000 --private 1000000001 --live

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOUSE = resolve(HERE, '..', '..')

// ── 参数 ────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2)
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) out[k] = true
      else {
        out[k] = v
        i++
      }
    } else out._.push(a)
  }
  return out
}

const args = parseArgs(process.argv.slice(2))
const houseDir = args.house ? resolve(String(args.house)) : HOUSE
const dry = Boolean(args.dry) || !args.live
const napcat = String(args.napcat || 'http://127.0.0.1:3000').replace(/\/+$/, '')

function line(s = '') {
  process.stdout.write(s + '\n')
}
function warn(s) {
  process.stderr.write('✗ ' + s + '\n')
}

// ── 读配置（只读 house.json 的两个字段，不 import core/config.mjs）────
function readHouseHints() {
  const p = join(houseDir, 'house.json')
  if (!existsSync(p)) return { agentId: 'kite', agents: [] }
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'))
    const agents = (raw.agents ?? []).map((a) => ({ id: a.id, name: a.name ?? a.id }))
    return { agentId: agents[0]?.id ?? 'kite', agents }
  } catch {
    return { agentId: 'kite', agents: [] }
  }
}

// ── 入站：文本交给内核，拿回一条要发出去的文本 ──────────────────────
const seen = new Map() // message_id → 时间戳；幂等用
const IDEMPOTENT_MS = 10 * 60 * 1000

function inbound({ messageId, sender, text, kind = 'group', target = '' }) {
  if (messageId !== undefined) {
    const t = seen.get(messageId)
    if (t && Date.now() - t < IDEMPOTENT_MS) return { skipped: 'duplicate' }
    seen.set(messageId, Date.now())
  }

  const hints = readHouseHints()
  const agentId = String(args.agent || hints.agentId)
  const boot = join(houseDir, 'core', 'boot.mjs')
  if (!existsSync(boot)) return { error: `找不到内核入口 ${boot}` }

  const r = spawnSync(
    process.execPath,
    [boot, 'say', '--dir', houseDir, '--agent', agentId, '--text', String(text)],
    { encoding: 'utf8', timeout: 120000 },
  )
  if (r.error) return { error: `内核没跑起来：${r.error.message}` }
  if (r.status !== 0) return { error: (r.stderr || r.stdout || '').trim().slice(0, 300) || `内核退出码 ${r.status}` }

  const body = (r.stdout || '')
    .split('\n')
    .filter((l) => l.trim() && !l.startsWith('→ ') && !l.startsWith('✗ ') && !l.startsWith('  ') && !l.startsWith('（'))
    .join('\n')
    .trim()
  if (!body) return { error: '内核没有给出正文（可能只写了 journal）' }
  return { ok: true, reply: body, agentId, sender, kind, target }
}

// ── 出站：NapCat（OneBot v11）HTTP ──────────────────────────────────
async function send({ reply, kind, target }) {
  const action = kind === 'private' ? 'send_private_msg' : 'send_group_msg'
  const body = kind === 'private' ? { user_id: Number(target), message: reply } : { group_id: Number(target), message: reply }
  const res = await fetch(`${napcat}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok || (json.status && json.status !== 'ok') || json.retcode !== 0) {
    throw new Error(`NapCat 回 ${res.status}：${JSON.stringify(json).slice(0, 200)}`)
  }
  return json.data?.message_id
}

// ── dry：只打印一段收发 ─────────────────────────────────────────────
async function runDry() {
  const text = String(args.text || '晚上好，今天在忙什么？')
  const kind = args.private ? 'private' : 'group'
  const target = String(args.private || args.group || '123456')
  const who = kind === 'group' ? `QQ 群 ${target}` : `QQ ${target}`
  const hints = readHouseHints()
  const agent = hints.agents.find((a) => a.id === (args.agent || hints.agentId))
  const name = agent?.name ?? args.agent ?? hints.agentId

  line(`[dry] 收到 ${who} · ${args.sender || '一位群友'}：「${text}」`)
  line(`[dry] 交给内核：node core/boot.mjs say --agent ${agent?.id ?? hints.agentId} --text 「${text}」`)
  line(`[dry] 内核回：「收到啦，我去看看今天剩下的事。」（示例；dry 不跑模型、不读记忆）`)
  line(`[dry] 由 ${name} 发回 ${who}：「收到啦，我去看看今天剩下的事。」`)
  line('[dry] 一条也没真发出去；出口闸在内核 core/deliver.mjs，这里不碰。')

  // 有一点要确定：dry 也不该 spawn 内核（demo 的模型不通，会等超时）。
  if (args.spawn) {
    const r = inbound({ messageId: `dry-${Date.now()}`, sender: 'dry', text, kind, target })
    line(`[dry] 真实入站结果：${r.error ? '✗ ' + r.error : '✓ ' + r.reply}`)
  }
  return 0
}

// ── 主流程 ──────────────────────────────────────────────────────────
async function main() {
  if (dry) return runDry()

  const text = String(args.text || '')
  if (!text) {
    warn('真跑要给一条收到的文本：--text "…"（这个示例不内置 OneBot 服务器，正式接入用 NapCat 的 HTTP 上报）')
    return 2
  }
  const kind = args.private ? 'private' : 'group'
  const target = String(args.private || args.group || '')
  if (!target) {
    warn('真跑要指定 --group <群号> 或 --private <QQ>')
    return 2
  }

  const r = inbound({ messageId: args.messageId, sender: args.sender || 'someone', text, kind, target })
  if (r.skipped) {
    line(`↺ 跳过（${r.skipped}）：${args.messageId}`)
    return 0
  }
  if (r.error) {
    warn(r.error)
    return 1
  }
  try {
    const id = await send(r)
    line(`✓ 已发：${kind === 'private' ? '私聊' : '群'} ${target} · message_id=${id ?? '?'}`)
    return 0
  } catch (e) {
    warn(e.message)
    return 1
  }
}

// 给以后扩展 BUILTINS 用：不 import core，只暴露契约里的四个字段。
export function createChannel(houseApi) {
  return {
    type: 'qq',
    describe: () => `QQ（NapCat ${napcat}，${dry ? 'dry' : 'live'}）`,
    async start({ config }) {
      return { napcat, group: config?.group, private: config?.private }
    },
    async stop() {},
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .then((code) => {
      process.exitCode = code ?? 0
    })
    .catch((e) => {
      warn(e.message)
      process.exitCode = 1
    })
}
