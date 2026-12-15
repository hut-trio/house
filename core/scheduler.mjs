// 调度层：定时任务挂在平台上，不绑任何会话。
// v0.4：真注册 / 真取消 / 真列举（schtasks、crontab）。
//
// 两条硬规矩：
//  1) 默认不动系统 —— 只有带 --apply 才真的写任务表；不带就只把「会执行的命令」打出来。
//  2) 执行器可注入 —— 测试用假执行器，不碰真 schtasks / crontab。

import { execFileSync } from 'node:child_process'
import { platform } from 'node:os'

const BACKENDS = {
  schtasks: { os: 'win32', label: 'Windows 计划任务', cmd: 'schtasks' },
  cron: { os: 'linux', label: 'cron / systemd timer', cmd: 'crontab' },
  memory: { os: '*', label: '内存后端（测试 / 演示）', cmd: null },
}

export const TASK_PREFIX = 'House'

/** 这台上能用哪种后端；配置里写 auto 时用这个结果。 */
export function detectBackend() {
  if (platform() === 'win32') return 'schtasks'
  if (platform() === 'linux' || platform() === 'darwin') return 'cron'
  return 'none'
}

export function resolveBackend(house) {
  const want = house.scheduler?.backend ?? 'auto'
  return want === 'auto' ? detectBackend() : want
}

/** 配置里写着的计划（agent.schedule）。 */
export function planFromConfig(house) {
  const rows = []
  for (const agent of house.agents) {
    const list = Array.isArray(agent.schedule) ? agent.schedule : agent.schedule ? [agent.schedule] : []
    for (const item of list) {
      rows.push({
        agent: agent.id,
        name: item.name ?? `${agent.id}-task`,
        when: item.when ?? item.cron ?? item.rrule ?? '未写时间',
        what: item.prompt ?? item.do ?? '',
        backend: resolveBackend(house),
        status: 'planned',
      })
    }
  }
  return rows
}

export function describeScheduler(house) {
  const backend = resolveBackend(house)
  const meta = BACKENDS[backend]
  return {
    backend,
    label: meta?.label ?? '无（这台上没有可用的任务表）',
    planned: planFromConfig(house),
    note: backend === 'none'
      ? '调度不可用：这台上没有 schtasks / cron，任务只能靠外部触发。'
      : '注册/取消/列举：node core/boot.mjs sched [--apply|--list|--cancel <任务名>]（不带 --apply 只打印命令，不动系统）。',
  }
}

// ── 任务名 / 时间 ─────────────────────────────────────────────────────
function safe(s) {
  return String(s).replace(/[^\w\u4e00-\u9fa5.-]+/g, '_').slice(0, 60)
}

export function taskId(house, row) {
  return `${TASK_PREFIX}-${safe(house.house.name)}-${safe(row.agent)}-${safe(row.name)}`
}

/** "07:30" / "7:30" / "0730" → {h,m}；认不出返回 null。 */
function parseWhen(when) {
  const m = String(when).match(/^(\d{1,2})[:：](\d{2})$/) || String(when).match(/^(\d{2})(\d{2})$/)
  if (!m) return null
  const h = Number(m[1])
  const mi = Number(m[2])
  if (h > 23 || mi > 59) return null
  return { h, m: mi }
}

function tickCommand(house, row, ctx = {}) {
  const node = ctx.node ?? process.execPath
  const boot = ctx.boot ?? house.__bootPath
  const dir = ctx.dir ?? house.__dir
  return `"${node}" "${boot}" tick --dir "${dir}" --agent ${row.agent} --task "${row.name}"`
}

// ── 执行器 ────────────────────────────────────────────────────────────
// 默认执行器：跑一条命令，返回 {code, stdout, stderr}；不抛异常。
export function defaultRunner(cmd, args) {
  try {
    const stdout = execFileSync(cmd, args, { encoding: 'utf8', timeout: 20000, windowsHide: true })
    return { code: 0, stdout, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? e.message ?? '') }
  }
}

// ── schtasks ─────────────────────────────────────────────────────────
function schtasksAdapter(house, runner, ctx = {}) {
  return {
    backend: 'schtasks',
    label: BACKENDS.schtasks.label,
    commands: { register: [], cancel: [] },
    register(row) {
      const t = parseWhen(row.when)
      if (!t) return { ok: false, reason: `时间认不出（要 HH:MM）：${row.when}` }
      const id = taskId(house, row)
      const args = [
        '/Create', '/TN', id,
        '/SC', 'DAILY',
        '/ST', `${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')}`,
        '/TR', tickCommand(house, row, ctx),
        '/F',
      ]
      this.commands.register.push(['schtasks', ...args])
      const r = runner('schtasks', args)
      return r.code === 0 ? { ok: true, id } : { ok: false, reason: r.stderr || `exit ${r.code}`, id }
    },
    cancel(id) {
      const args = ['/Delete', '/TN', id, '/F']
      this.commands.cancel.push(['schtasks', ...args])
      const r = runner('schtasks', args)
      return r.code === 0 ? { ok: true, id } : { ok: false, reason: r.stderr || `exit ${r.code}`, id }
    },
    list() {
      const r = runner('schtasks', ['/Query', '/FO', 'CSV', '/NH'])
      if (r.code !== 0) return { ok: false, reason: r.stderr || `exit ${r.code}`, tasks: [] }
      const tasks = []
      for (const line of r.stdout.split(/\r?\n/)) {
        if (!line.startsWith('"')) continue
        const cells = line.match(/"((?:[^"]|"")*)"/g)?.map((s) => s.slice(1, -1).replace(/""/g, '"')) ?? []
        const [name, next, status] = cells
        if (name && name.startsWith(`${TASK_PREFIX}-`)) tasks.push({ id: name, next, status })
      }
      return { ok: true, tasks }
    },
  }
}

// ── crontab ──────────────────────────────────────────────────────────
function cronMarker(house, row) {
  return `# ${taskId(house, row)}`
}

function cronAdapter(house, runner, ctx = {}) {
  return {
    backend: 'cron',
    label: BACKENDS.cron.label,
    commands: { register: [], cancel: [] },
    register(row) {
      const t = parseWhen(row.when)
      if (!t) return { ok: false, reason: `时间认不出（要 HH:MM）：${row.when}` }
      const id = taskId(house, row)
      const line = `${t.m} ${t.h} * * * ${tickCommand(house, row, ctx)} ${cronMarker(house, row)}`
      const cur = runner('crontab', ['-l'])
      // 按行尾整条标记匹配，不用子串：名字是 daily 的任务不能把 daily-2 那行也删掉。
      const marker = cronMarker(house, row)
      const body = (!cur.code ? cur.stdout : '')
        .split(/\r?\n/)
        .filter((l) => !l.trimEnd().endsWith(marker))
        .join('\n')
        .trimEnd()
      const next = body ? `${body}\n${line}\n` : `${line}\n`
      this.commands.register.push(['crontab', ['-']])
      const r = runner('crontab', ['-'], next)
      return r.code === 0 ? { ok: true, id } : { ok: false, reason: r.stderr || `exit ${r.code}`, id }
    },
    cancel(id) {
      const cur = runner('crontab', ['-l'])
      if (cur.code !== 0) return { ok: false, reason: '这台没有 crontab', id }
      // 同上：只删「行尾整条标记等于自己的」那行。includes 会把 daily-2 一起删掉。
      const marker = `# ${id}`
      const kept = cur.stdout.split(/\r?\n/).filter((l) => !l.trimEnd().endsWith(marker))
      this.commands.cancel.push(['crontab', ['-'], kept.join('\n') + '\n'])
      const r = runner('crontab', ['-'], kept.join('\n') + '\n')
      return r.code === 0 ? { ok: true, id } : { ok: false, reason: r.stderr || `exit ${r.code}`, id }
    },
    list() {
      const cur = runner('crontab', ['-l'])
      if (cur.code !== 0) return { ok: true, tasks: [] }
      const tasks = cur.stdout.split(/\r?\n/)
        .map((l) => l.match(new RegExp(`# (${TASK_PREFIX}-\\S+)$`)))
        .filter(Boolean)
        .map((m) => ({ id: m[1], next: '', status: 'running' }))
      return { ok: true, tasks }
    },
  }
}

// ── 内存后端（测试 / --dry 演示）─────────────────────────────────────────
export function memoryAdapter() {
  const tasks = new Map()
  return {
    backend: 'memory',
    label: BACKENDS.memory.label,
    commands: { register: [], cancel: [] },
    register(row) {
      const id = row.id
      tasks.set(id, { id, name: row.name, agent: row.agent, when: row.when })
      this.commands.register.push(['memory', ['register', id]])
      return { ok: true, id }
    },
    cancel(id) {
      const had = tasks.delete(id)
      this.commands.cancel.push(['memory', ['cancel', id]])
      return had ? { ok: true, id } : { ok: false, reason: `没有这个任务：${id}` }
    },
    list() {
      return { ok: true, tasks: [...tasks.values()] }
    },
  }
}

/** 只记录、不执行的执行器（--dry 用）。 */
export function recordingRunner(log) {
  return (cmd, args, input) => {
    log.push(input === undefined ? [cmd, ...args] : [cmd, ...args, `<<${String(input).length} 字节`])
    return { code: 0, stdout: '', stderr: '' }
  }
}

/** 按 backend 造适配器；dry 时执行器只记账，不碰真系统。 */
export function createAdapter(house, { backend = resolveBackend(house), runner = defaultRunner, dry = false, ctx = {} } = {}) {
  if (backend === 'none') return null
  if (backend === 'memory') return memoryAdapter()
  if (backend === 'cron') return cronAdapter(house, dry ? recordingRunner([]) : runner, ctx)
  if (backend === 'schtasks') return schtasksAdapter(house, dry ? recordingRunner([]) : runner, ctx)
  return null
}

/** 把配置里的计划全部注册上；dry 时只收集命令。 */
export function applyPlan(house, { adapter, dry = false } = {}) {
  const rows = planFromConfig(house)
  const results = []
  for (const row of rows) {
    const id = taskId(house, row)
    if (dry) {
      // dry 也走一遍适配器：执行器是记账器，只收集「会执行的命令」，不碰系统
      if (adapter) adapter.register({ ...row, id })
      results.push({ id, ok: true, dry: true, when: row.when, agent: row.agent })
      continue
    }
    const r = adapter.register({ ...row, id })
    results.push({ id, agent: row.agent, when: row.when, ...r })
  }
  return results
}
