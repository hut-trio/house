// 出口闸适配器：小屋不自己实现规则，只调用一个可移植的 CLI，按退出码判定。
// 契约：0 放行 / 3 拦下 / 2 参数或配置错。闸没跑起来（非 0/2/3）按「拦下」处理（fail-closed）。
//
// house.json 里可选：
//   "guard": {
//     "command": "node",
//     "args": ["vendor/outbound-guard/bin/check.mjs"],
//     "config": "guard.json",        // 可选：渠道映射与禁词
//     "mode": "enforce",             // enforce | dry（dry 只记 wouldBlock）
//     "timeoutMs": 5000
//   }
import { spawnSync } from 'node:child_process'

const STDIN_THRESHOLD = 800 // 超过这个长度或带换行，就走 --stdin（命令行参数装不下长文案）

export function checkGuard(house, { channel, text, kind = 'text', target } = {}) {
  const g = house?.guard
  if (!g || !g.command) return { ok: true, skipped: true }

  const body = String(text ?? '')
  const useStdin = g.stdin !== false && (body.length > STDIN_THRESHOLD || body.includes('\n'))
  const args = [...(g.args || [])]
  args.push('--channel', String(channel ?? ''), '--kind', kind)
  args.push(useStdin ? '--stdin' : '--text', ...(useStdin ? [] : [body]))
  args.push('--json')
  if (g.config) args.push('--config', g.config)
  if (g.mode) args.push('--mode', g.mode)
  if (target) args.push('--target', String(target))

  const r = spawnSync(g.command, args, {
    encoding: 'utf8',
    input: useStdin ? body : undefined,
    timeout: g.timeoutMs ?? 5000,
    maxBuffer: 4 * 1024 * 1024,
  })
  let verdict = null
  try { verdict = JSON.parse(String(r.stdout || '').trim()) } catch {}

  if (r.status === 0) return { ok: true, verdict }
  if (r.status === 3) {
    return { ok: false, code: verdict?.rule ?? 'guard-blocked', reason: verdict?.reason ?? '出口闸拦下' }
  }
  if (r.status === 2) {
    return { ok: false, code: 'guard-config', reason: `出口闸配置错：${verdict?.reason ?? r.stderr?.slice(0, 200) ?? ''}` }
  }
  return { ok: false, code: 'guard-error', reason: `出口闸没跑起来（exit ${r.status}）：${(r.error?.message ?? r.stderr ?? '').slice(0, 200)}` }
}
