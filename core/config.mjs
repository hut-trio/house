// 配置的唯一入口：读 house.json → 补默认值 → 校验 → 给出解析好的绝对路径。
// 设计原则：配置文件就是唯一真源，程序不另存一份状态。

import { readFileSync, existsSync } from 'node:fs'
import { join, isAbsolute, resolve } from 'node:path'

export const AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/

export const DRAWERS = ['facts', 'pending', 'episodes', 'journal']

export const DEFAULTS = {
  house: { name: 'my-house', port: 5190, timezone: 'Asia/Shanghai', locale: 'zh-CN' },
  memory: { root: 'data/memory', drawers: DRAWERS },
  channels: { web: { type: 'builtin-web' } },
  scheduler: { backend: 'auto' },
  agents: [],
  // 模型：默认走本机，key 留空。换成云端只要改 baseURL + apiKey + model。
  model: {
    default: 'local',
    providers: {
      local: {
        type: 'openai-compatible',
        baseURL: 'http://127.0.0.1:8095/v1',
        model: 'local',
        apiKey: '',
        maxTokens: 400,
        timeoutMs: 90000,
        thinking: false,
      },
    },
    contextChars: 2600,
    maxReplyChars: 240,
  },
}

function clone(o) {
  return JSON.parse(JSON.stringify(o))
}

/** 把外部配置补全成完整形态；不抛错，只记警告。 */
export function normalize(raw, houseDir) {
  const warnings = []
  const cfg = clone(DEFAULTS)

  cfg.house = { ...DEFAULTS.house, ...(raw.house ?? {}) }
  cfg.memory = { ...DEFAULTS.memory, ...(raw.memory ?? {}) }
  cfg.scheduler = { ...DEFAULTS.scheduler, ...(raw.scheduler ?? {}) }
  cfg.channels = raw.channels ?? clone(DEFAULTS.channels)
  cfg.agents = raw.agents ?? []
  cfg.model = {
    ...DEFAULTS.model,
    ...(raw.model ?? {}),
    providers: { ...DEFAULTS.model.providers, ...(raw.model?.providers ?? {}) },
  }

  if (raw.$schema) cfg.$schema = raw.$schema

  // 出口闸（可选）：把命令里的相对路径按「屋目录」解析，别人在哪运行都一样。
  if (raw.guard && raw.guard.command) {
    const g = { ...raw.guard }
    const abs = (p) => (isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p) ? p : resolve(houseDir, p))
    if (Array.isArray(g.args) && g.args.length) g.args = [abs(g.args[0]), ...g.args.slice(1)]
    if (g.config) g.config = abs(g.config)
    cfg.guard = g
  }

  const memoryRoot = isAbsolute(cfg.memory.root)
    ? cfg.memory.root
    : resolve(houseDir, cfg.memory.root)

  cfg.agents = cfg.agents.map((a) => {
    const agent = {
      id: String(a.id ?? '').trim(),
      name: String(a.name ?? a.id ?? '').trim(),
      role: a.role ?? 'generic',
      persona: a.persona ?? `data/personas/${a.id}.md`,
      channels: Array.isArray(a.channels) ? a.channels : [],
      model: a.model ?? 'default',
      schedule: a.schedule ?? null,
    }
    if (!agent.channels.length) {
      agent.channels = Object.keys(cfg.channels).slice(0, 1)
      if (agent.channels.length) {
        warnings.push(`agent "${agent.id}" 没写 channels，默认挂到 "${agent.channels[0]}"`)
      }
    }
    return agent
  })

  return {
    ...cfg,
    houseDir,
    memoryRoot,
    memory: { ...cfg.memory, root: memoryRoot },
    warnings,
  }
}

/** 严格校验：返回错误列表（空 = 通过）。 */
export function validate(cfg) {
  const errors = []
  const ids = new Set()

  if (!cfg.house.name) errors.push('house.name 不能为空')

  for (const a of cfg.agents) {
    if (!AGENT_ID_RE.test(a.id)) {
      errors.push(`agent id "${a.id}" 不合法（小写字母/数字/-/_，1–32 位）`)
      continue
    }
    if (ids.has(a.id)) errors.push(`agent id 重复：${a.id}`)
    ids.add(a.id)
    if (!a.name) errors.push(`agent "${a.id}" 缺 name`)
    for (const c of a.channels) {
      if (!cfg.channels[c]) errors.push(`agent "${a.id}" 挂了不存在的通道 "${c}"`)
    }
  }

  if (!cfg.agents.length) errors.push('至少要有一只 agent')

  const backends = ['auto', 'schtasks', 'cron', 'none']
  if (!backends.includes(cfg.scheduler.backend)) {
    errors.push(`scheduler.backend 只能是 ${backends.join(' / ')}`)
  }

  if (!cfg.model.providers[cfg.model.default]) {
    errors.push(`model.default "${cfg.model.default}" 不在 providers 里`)
  }
  for (const a of cfg.agents) {
    if (a.model && a.model !== 'default' && !cfg.model.providers[a.model]) {
      errors.push(`agent "${a.id}" 用了不存在的模型档 "${a.model}"`)
    }
  }

  return errors
}

/** 读 house.json 并回到可用形态。 */
export function loadHouse(houseDir) {
  const cfgPath = join(houseDir, 'house.json')
  if (!existsSync(cfgPath)) {
    throw new Error(`找不到 ${cfgPath}——先跑 house init 生成一间屋`)
  }
  let raw
  try {
    raw = JSON.parse(readFileSync(cfgPath, 'utf8'))
  } catch (e) {
    throw new Error(`${cfgPath} 不是合法 JSON：${e.message}`)
  }
  return normalize(raw, houseDir)
}

/** 把规范化的配置写回 house.json（init / 迁移用）。 */
export function toFileShape(cfg) {
  return {
    $schema: 'house.schema.json',
    house: cfg.house,
    memory: { root: 'data/memory', drawers: DRAWERS },
    channels: cfg.channels,
    scheduler: cfg.scheduler,
    model: {
      default: cfg.model.default,
      providers: cfg.model.providers,
      contextChars: cfg.model.contextChars,
      maxReplyChars: cfg.model.maxReplyChars,
    },
    agents: cfg.agents,
  }
}

