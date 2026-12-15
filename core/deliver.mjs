// 出口闸：所有往外说的话，都从这一个函数出去。
// 通道只负责收发，不在自己的代码里挂闸——否则每接一个通道就要重挂一次。
//
// v0.2 的闸只做三件窄事：空串、超长、必填通道名。
// 真正的规则（敏感词、频率、身份、白名单）等规则文档定下来再加，加在这里，不散到通道里。

import { now } from './memory.mjs'
import { checkGuard } from './guard.mjs'

export const GUARD = {
  maxChars: 2000,
  requireChannel: true,
}

export function checkOutbound(house, { text, channel }) {
  const raw = String(text ?? '')
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, code: 'empty', reason: '空内容不往外发' }
  if (GUARD.requireChannel && !channel) {
    return { ok: false, code: 'no-channel', reason: '没有通道名，不知道从哪个门出去' }
  }
  if (trimmed.length > GUARD.maxChars) {
    return {
      ok: false,
      code: 'too-long',
      reason: `正文 ${trimmed.length} 字，超过上限 ${GUARD.maxChars}——长内容请走文件`,
    }
  }
  return { ok: true, text: trimmed }
}

/** 唯一的出口。通道拿到回复后调它，别自己发。 */
export async function deliver(house, { agent, channel, text, meta = {} }) {
  const checked = checkOutbound(house, { text, channel })
  if (!checked.ok) {
    return { ok: false, ...checked, agent: agent?.id ?? null, channel: channel ?? null }
  }
  // 第二道：可移植的出口闸（house.json 里配了 guard 才走）。闸出错也拦——宁可少发一句。
  const g = checkGuard(house, { channel, text: checked.text, kind: meta.kind ?? 'text', target: meta.target })
  if (!g.ok) {
    return { ok: false, code: g.code, reason: g.reason, agent: agent?.id ?? null, channel: channel ?? null }
  }
  return {
    ok: true,
    text: checked.text,
    agent: agent?.id ?? null,
    channel,
    at: now(),
    guard: g.skipped ? null : (g.verdict ?? { ok: true }),
    meta,
  }
}

