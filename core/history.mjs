// 对话历史：每只 agent 每个通道一份 JSONL，记「对方说了什么 / 我回了什么」。
// 只给上下文用最近几轮；文件本身可读、可 grep、可整份删掉（删了就是失忆）。
// 被出口闸拦下的话不进历史（没发出去的话不算说过），只留 refused 代号。

import { existsSync, mkdirSync, readFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'

export function historyFile(house, agent, channel) {
  return join(house.memoryRoot, 'agents', agent.id, 'chat', `${channel}.jsonl`)
}

export function appendHistory(house, agent, channel, { user, reply = null, code = null } = {}) {
  const file = historyFile(house, agent, channel)
  mkdirSync(join(house.memoryRoot, 'agents', agent.id, 'chat'), { recursive: true })
  const row = { at: new Date().toISOString(), user: String(user ?? ''), reply: reply === null ? null : String(reply), code }
  appendFileSync(file, JSON.stringify(row) + '\n', 'utf8')
  return file
}

/** 最近 maxTurns 轮（只取发出去的回复；被拦下的留痕但不进上下文）。 */
export function loadHistory(house, agent, channel, { maxTurns = 3 } = {}) {
  const file = historyFile(house, agent, channel)
  if (!existsSync(file)) return []
  let lines = []
  try {
    lines = readFileSync(file, 'utf8').split('\n').filter(Boolean)
  } catch {
    return []
  }
  const rows = []
  for (const line of lines.slice(-maxTurns * 3)) {
    try {
      const r = JSON.parse(line)
      if (r && r.reply) rows.push(r)
    } catch {}
  }
  return rows.slice(-maxTurns)
}
