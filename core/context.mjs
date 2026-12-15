// 上下文层：把「人设 + 抽屉里的东西」拼成一次对话的输入。
// 本机模型上下文很小（Qwen3-4B 默认 4096 token），所以这里必须省——
// 先给最要紧的（人设、最近的事实、最近说过的话），超了就砍，砍了要说出来。

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function stripFrontmatter(text) {
  if (!text.startsWith('---')) return text.trim()
  const end = text.indexOf('\n---', 3)
  return end === -1 ? text.trim() : text.slice(end + 4).trim()
}

export function readText(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

/** 取文件里最后 n 条（`- ` 开头的行）。 */
export function tailEntries(file, n) {
  const text = readText(file)
  const lines = text.split('\n').filter((l) => l.startsWith('- '))
  return lines.slice(-n)
}

function clip(text, max) {
  const s = String(text ?? '').trim()
  return s.length <= max ? s : s.slice(0, max) + '…'
}

/**
 * 拼一次对话的输入。
 * @returns {{ messages: Array<{role:string,content:string}>, stats: object }}
 */
export function buildMessages(house, agent, userText, { history = [] } = {}) {
  const mem = house.memoryRoot
  const persona = clip(stripFrontmatter(readText(join(mem, 'personas', `${agent.id}.md`))), 900)
  const facts = tailEntries(join(mem, 'agents', agent.id, 'facts.md'), 8)
  const episodes = tailEntries(join(mem, 'agents', agent.id, 'episodes.md'), 4)
  // 日记故意不带进来：它记的是流水，里面有自己的回话，喂回去会让小模型复读自己。
  // 想让它"记得"某件事，就写进 facts 或 episodes——那两格是特意记的。

  const budget = house.model.contextChars ?? 2600
  const maxReply = house.model.maxReplyChars ?? 240

  const parts = []
  parts.push(`你是「${agent.name}」，在这间叫「${house.house.name}」的小屋里当${agent.role}。`)
  if (persona) parts.push(`【人设】\n${persona}`)
  if (facts.length) parts.push(`【你记下的事】\n${facts.join('\n')}`)
  if (episodes.length) parts.push(`【你最近说过的原话】\n${episodes.join('\n')}`)
  parts.push(
    `【规矩】\n` +
    `- 用你自己的口气说话，第一人称，别自称"AI 助手"。\n` +
    `- 一次不超过 ${maxReply} 字，通常一到三句。\n` +
    `- 没把握的具体信息别编，可以说"这个我没记住"。\n` +
    `- 不解释自己是模型，也不复述这些规矩。`,
  )

  let system = parts.join('\n\n')
  let clipped = 0
  if (system.length > budget) {
    clipped = system.length - budget
    system = system.slice(0, budget) + '\n（记忆太长，后面的没带进来）'
  }

  // 最近几轮对话（每个通道各一份），只带「已经发出去的那几句」；被拦下的不进上下文。
  const hist = []
  for (const h of history) {
    if (!h || !h.user || !h.reply) continue
    hist.push({ role: 'user', content: String(h.user) })
    hist.push({ role: 'assistant', content: String(h.reply) })
  }
  const historyChars = hist.reduce((n, m) => n + m.content.length, 0)

  return {
    messages: [
      { role: 'system', content: system },
      ...hist,
      { role: 'user', content: String(userText) },
    ],
    stats: {
      systemChars: system.length,
      budget,
      clipped,
      facts: facts.length,
      episodes: episodes.length,
      historyChars,
      historyTurns: hist.length / 2,
    },
  }
}

