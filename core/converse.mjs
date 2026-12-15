// 对话循环：一句话进来 → 拼上下文 → 问模型 → 过出口闸 → 记进日记 → 回出去。
// 通道和 CLI 都只调这一个函数，不要再各写一份。

import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildMessages } from './context.mjs'
import { chat } from './model.mjs'
import { deliver } from './deliver.mjs'
import { now } from './memory.mjs'
import { loadHistory, appendHistory } from './history.mjs'

function oneLine(s, max = 200) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : t.slice(0, max) + '…'
}

export async function converse(house, agent, userText, opts = {}) {
  const channel = opts.channel ?? agent.channels[0] ?? 'unknown'
  const history = loadHistory(house, agent, channel, { maxTurns: opts.turns ?? 3 })
  const { messages, stats } = buildMessages(house, agent, userText, { history })

  const reply = await chat(house, agent, messages, opts)
  const out = await deliver(house, { agent, channel, text: reply.text })

  const dir = join(house.memoryRoot, 'agents', agent.id)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  appendFileSync(
    join(dir, 'journal.md'),
    `- ${now()} · 对方说：${oneLine(userText)}｜我说：${out.ok ? oneLine(out.text) : `[未发出 ${out.code}] ${oneLine(out.reason || '')}`}\n`,
    'utf8',
  )
  // 只有真发出去的回话进「最近几轮」；被拦下的留痕（reply=null）但不进上下文。
  appendHistory(house, agent, channel, { user: userText, reply: out.ok ? out.text : null, code: out.ok ? null : out.code })

  return {
    agent: agent.id,
    channel,
    text: out.ok ? out.text : '',
    delivered: out.ok,
    refused: out.ok ? null : { code: out.code, reason: out.reason },
    model: { provider: reply.provider, name: reply.model, ms: reply.ms, usage: reply.usage },
    context: stats,
  }
}
