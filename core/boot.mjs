#!/usr/bin/env node
// 命令行入口：init / status / agents / remember / serve / doctor
// v0.1 的目标只有一个——证明「文件就是状态」这件事能跑起来。

import { mkdirSync, existsSync, writeFileSync, readFileSync, accessSync, constants } from 'node:fs'
import { resolve, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadHouse, normalize, validate, toFileShape, DRAWERS } from './config.mjs'
import { ensureHouse, inventory, remember, now } from './memory.mjs'
import { describeChannels, resolveChannel } from './channels.mjs'
import { describeScheduler, planFromConfig, resolveBackend, createAdapter, applyPlan, taskId } from './scheduler.mjs'
import { converse } from './converse.mjs'
import { resolveProvider } from './model.mjs'

const BOOT_PATH = fileURLToPath(import.meta.url)

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) args[key] = true
      else { args[key] = next; i++ }
    } else args._.push(a)
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const command = args._[0] ?? 'help'
const houseDir = args.dir ? resolve(process.cwd(), args.dir) : process.cwd()

function line(s = '') { process.stdout.write(s + '\n') }
function die(msg) { process.stderr.write('✗ ' + msg + '\n'); process.exitCode = 1 }

// ── init ─────────────────────────────────────────────────────────────
// ── wizard（首启向导）──────────────────────────────────────────────────
// 四个问题，全部可以回车跳过；stdin 不是 TTY（管道/CI）时也能跑，答案按行读。
async function wizardAnswers() {
  const isTTY = Boolean(process.stdin.isTTY)
  let rl = null
  let queue = []
  if (isTTY) {
    const { createInterface } = await import('node:readline/promises')
    rl = createInterface({ input: process.stdin, output: process.stdout })
  } else {
    // 管道 / CI / 测试：一次读完全部答案，按行取（readline 在管道的 stdin 上会等不到行）
    try { queue = readFileSync(0, 'utf8').split(/\r?\n/) } catch { queue = [] }
  }
  let idx = 0
  const ask = async (q, def) => {
    const hint = def ? `（回车 = ${def}）` : ''
    let a = ''
    if (isTTY) {
      try { a = String(await rl.question(`${q}${hint}：`)) } catch { a = '' }
    } else {
      line(`${q}${hint}：`)
      a = idx < queue.length ? queue[idx++] : ''
    }
    a = String(a).trim()
    return a || String(def || '')
  }
  try {
    line('造一间屋，四件事，全部可以回车跳过。')
    const name = await ask('屋名', basename(houseDir) || 'my-house')
    const port = Number(await ask('网页端口', String(args.port ?? 5190))) || 5190
    const agentsLine = await ask('住几口人（id:名字:角色，逗号分隔）', 'kite:小风:值班, luna:小露:陪聊')
    const agentSpecs = agentsLine.split(/[,，]/).map((s) => s.trim()).filter(Boolean)
    const chanAns = await ask('从哪儿说话：1 只网页 / 2 网页+命令行', '2')
    const channels = String(chanAns).startsWith('1') ? ['web'] : ['web', 'cli']
    const modelAns = await ask('模型：1 本机(127.0.0.1:8095) / 2 云端 / 3 mock 先试试', '1')
    let model = 'local'
    let baseURL = args['model-url'] ?? 'http://127.0.0.1:8095/v1'
    let modelName = args['model-name'] ?? 'local'
    if (String(modelAns).startsWith('2')) {
      model = 'cloud'
      baseURL = await ask('云端地址（OpenAI 兼容，到 /v1）', 'https://api.deepseek.com/v1')
      modelName = await ask('模型名', 'deepseek-chat')
    } else if (String(modelAns).startsWith('3')) {
      model = 'mock'
    }

    // ── 校验：宁可现在就说清楚，别造出一间打不开的屋 ──
    if (!agentSpecs.length) die('至少要有一个人住进来（id:名字:角色）')
    const seen = new Set()
    for (const spec of agentSpecs) {
      const [id] = String(spec).split(':')
      if (!/^[a-z0-9][a-z0-9_-]{0,23}$/i.test(id)) die(`id 只能用字母数字和 - _，最多 24 字："${id}"`)
      if (seen.has(id)) die(`id 重复了：${id}（一只一个）`)
      seen.add(id)
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) die(`端口要是 1..65535 的整数，收到的是 ${port}`)

    // ── 预览 + 确认：四问完了先给一眼，默认就造 ──
    line('')
    line('将这样造：')
    line(`  屋名    ${name}`)
    line(`  网页端口 ${port}`)
    line(`  住的人   ${agentSpecs.length} 位 · ${agentSpecs.join(' / ')}`)
    line(`  说话     ${channels.join(' + ')}`)
    line(`  模型     ${model === 'mock' ? 'mock（不联网，先试流程）' : model === 'cloud' ? `云端 ${modelName} @ ${baseURL}` : `本机 ${modelName} @ ${baseURL}`}`)
    const sure = await ask('就这样造？（y/n）', 'y')
    if (!/^y/i.test(sure)) {
      line('好，什么都没写。')
      process.exit(0)
    }
    if (process.stdin.isTTY) rl.write(`\n`)
    return { name, port, agentSpecs, channels, model, baseURL, modelName }
  } finally {
    if (rl) rl.close()
  }
}

async function cmdInit() {
  mkdirSync(houseDir, { recursive: true })
  const cfgPath = join(houseDir, 'house.json')

  if (existsSync(cfgPath) && !args.force) {
    return die(`这里已经有一间屋了：${cfgPath}（要重建加 --force，旧的会被覆盖）`)
  }

  // 首启向导：一条命令问四件事（屋名 / 几口人 / 从哪儿说话 / 什么模型）。
  // 全回车就走默认；测试里用 stdin 喂答案（spawnSync input）。
  let wiz = null
  if (args.wizard) wiz = await wizardAnswers()

  const agents = []
  const rawAgents = wiz ? [].concat(wiz.agentSpecs) : [].concat(args.agent ?? [])
  if (rawAgents.length) {
    for (const spec of rawAgents) {
      const [id, name, role] = String(spec).split(':')
      if (!id) return die(`--agent 格式是 id:名字:角色，收到的是 "${spec}"`)
      agents.push({ id, name: name ?? id, role: role ?? 'generic', channels: wiz ? wiz.channels : ['web'], model: 'default' })
    }
  } else {
    agents.push(
      { id: 'kite', name: '小风', role: '值班', channels: ['web', 'cli'], model: 'default',
        schedule: [{ name: '早安', when: '07:30', prompt: '看一眼昨天留下的事，挑一件今天要做的' }] },
      { id: 'luna', name: '小露', role: '陪聊', channels: ['web'], model: 'default' },
    )
  }

  const channels = { web: { type: 'builtin-web' } }
  if (!wiz || wiz.channels.includes('cli')) channels.cli = { type: 'stdio' }

  const modelKey = wiz?.model ?? 'local'
  const providers = {
    local: {
      type: 'openai-compatible',
      baseURL: wiz?.baseURL ?? args['model-url'] ?? 'http://127.0.0.1:8095/v1',
      model: wiz?.modelName ?? args['model-name'] ?? 'local',
      apiKey: '',
      maxTokens: 400,
      timeoutMs: 90000,
      thinking: false,
    },
  }
  if (modelKey === 'mock') providers.mock = { type: 'mock' }
  if (modelKey === 'cloud') providers.cloud = { ...providers.local, type: 'openai-compatible', apiKey: '' }

  const raw = {
    $schema: 'house.schema.json',
    house: { name: wiz?.name ?? args.name ?? basename(houseDir) ?? 'my-house', port: Number(wiz?.port ?? args.port ?? 5190), timezone: 'Asia/Shanghai' },
    memory: { root: 'data/memory', drawers: DRAWERS },
    channels,
    scheduler: { backend: 'auto' },
    model: {
      default: modelKey === 'cloud' ? 'cloud' : modelKey === 'mock' ? 'mock' : 'local',
      providers,
      contextChars: 2600,
      maxReplyChars: 240,
    },
    agents,
  }

  const cfg = normalize(raw, houseDir)
  const errors = validate(cfg)
  if (errors.length) return die('配置不合法：\n  - ' + errors.join('\n  - '))

  writeFileSync(cfgPath, JSON.stringify(raw, null, 2) + '\n', 'utf8')
  const created = ensureHouse(cfg)

  line(`✓ 屋造好了：${houseDir}`)
  line(`  配置文件  house.json`)
  line(`  记忆根    ${cfg.memoryRoot}`)
  line(`  agent     ${agents.map((a) => `${a.name}(${a.id})`).join('、')}`)
  line(`  新建文件  ${created.length} 个`)
  if (modelKey === 'cloud') {
    line('')
    line('⚠ 云端模型还没填 key：把 key 写进 house.json 的 model.providers.cloud.apiKey；')
    line('  没填的话 doctor 会标红、say 会失败（不静默降级）。')
  } else if (modelKey === 'mock') {
    line('')
    line('ℹ 现在是 mock 模型：不联网、不花钱，只验证「说一句 → 过闸 → 记日记」这条链路。')
    line('  换真模型：把 house.json 里 model.default 改成 local（或 cloud 并填 key）。')
  }
  line('')
  line('下一步：')
  line(`  node core/boot.mjs status --dir ${houseDir}     看这间屋现在什么样`)
  line(`  node core/boot.mjs serve --dir ${houseDir}      起网页入口（http://127.0.0.1:${cfg.house.port}/）`)
  line(`  node core/boot.mjs doctor --dir ${houseDir}     体检`)
}

// ── status ───────────────────────────────────────────────────────────
function cmdStatus() {
  const house = loadHouse(houseDir)
  const errors = validate(house)
  const inv = inventory(house)
  const sched = describeScheduler(house)

  if (args.json) {
    // 给机器看的：手机页/状态条/别的程序读这个，不解析上面的表格。
    let model = null
    try {
      const p = resolveProvider(house, house.agents[0] ?? {})
      model = { name: p.name, provider: p.type, model: p.model, baseURL: p.baseURL, hasKey: Boolean(p.apiKey) }
    } catch (e) {
      model = { error: e.message }
    }
    line(JSON.stringify({
      ok: errors.length === 0,
      house: { name: house.house.name, dir: houseDir, port: house.house.port },
      memoryRoot: house.memoryRoot,
      warnings: house.warnings,
      errors,
      agents: inv.agents.map((a) => ({ id: a.id, name: a.name, role: a.role, channels: a.channels, drawers: a.drawers })),
      channels: describeChannels(house),
      model,
      scheduler: { backend: sched.backend, label: sched.label, planned: sched.planned },
    }, null, 2))
    if (errors.length) process.exitCode = 1
    return
  }

  line(`「${house.house.name}」  ${houseDir}`)
  line(`记忆根：${house.memoryRoot}`)
  for (const w of house.warnings) line(`  ! ${w}`)
  line('')
  line('谁       id          角色       事实  待确认  原话')
  for (const a of inv.agents) {
    line(
      `${a.name.padEnd(8)} ${a.id.padEnd(11)} ${String(a.role).padEnd(9)} ` +
      `${String(a.drawers.facts).padStart(4)} ${String(a.drawers.pending).padStart(6)} ${String(a.drawers.episodes).padStart(5)}`,
    )
  }
  line('')
  line('通道：' + describeChannels(house).map((c) => `${c.name}(${c.status})`).join('  '))
  try {
    const p = resolveProvider(house, house.agents[0] ?? {})
    line(`模型：${p.name} · ${p.model} · ${p.baseURL}`)
  } catch (e) {
    line(`模型：✗ ${e.message}`)
  }
  line(`调度：${sched.label}  计划 ${sched.planned.length} 条`)
  for (const t of sched.planned) line(`  · ${t.name} @ ${t.when} → ${t.agent}`)
  if (errors.length) {
    line('')
    line('配置有问题：')
    for (const e of errors) line(`  ✗ ${e}`)
    process.exitCode = 1
  }
}

// ── agents ───────────────────────────────────────────────────────────
function cmdAgents() {
  const house = loadHouse(houseDir)
  for (const a of house.agents) {
    line(`${a.name}\t${a.id}\t${a.role}\t${a.channels.join(',')}`)
  }
}

// ── remember ─────────────────────────────────────────────────────────
function cmdRemember() {
  const house = loadHouse(houseDir)
  const agent = args.agent
  const text = args.text
  const kind = args.kind ?? 'facts'
  if (!agent) return die('要写谁？--agent <id>')
  if (!text || text === true) return die('写什么？--text "一句话"')
  const { file } = remember(house, agent, kind, text)
  line(`✓ ${kind} +1 → ${file}`)
}

// ── serve ────────────────────────────────────────────────────────────
async function cmdServe() {
  const house = loadHouse(houseDir)
  const errors = validate(house)
  if (errors.length) return die('配置不合法：\n  - ' + errors.join('\n  - '))

  const entries = []
  for (const agent of house.agents) {
    for (const name of agent.channels) {
      const impl = resolveChannel(house, name)
      if (impl.type !== 'builtin-web') continue
      if (entries.some((e) => e.name === name)) continue
      entries.push({ name, agent, impl, config: house.channels[name] })
    }
  }
  if (!entries.length) return die('没有 agent 挂在内置网页通道上')

  // --port 覆盖 house.json 里的端口：给测试/多开用，不动配置文件。
  const portOverride = args.port === undefined ? null : Number(args.port)
  if (portOverride !== null && (!Number.isInteger(portOverride) || portOverride < 1 || portOverride > 65535)) {
    return die('--port 要是 1..65535 的整数')
  }

  for (const entry of entries) {
    const cfg = portOverride === null ? entry.config : { ...entry.config, port: portOverride }
    const started = await entry.impl.start({ house, config: cfg, agent: entry.agent })
    line(`✓ ${entry.agent.name} 的网页入口：http://127.0.0.1:${started.port}/`)
  }
  line('（Ctrl+C 关掉；这一页读的就是记忆目录里的文件）')

  process.on('SIGINT', () => { line(''); process.exit(0) })
}

// ── say ──────────────────────────────────────────────────────────────
async function cmdSay() {
  const house = loadHouse(houseDir)
  const agentId = args.agent ?? house.agents[0]?.id
  const agent = house.agents.find((a) => a.id === agentId)
  if (!agent) return die(`没有这只 agent：${agentId}`)
  const text = args.text
  if (!text || text === true) return die('说什么？--text "一句话"')

  const p = resolveProvider(house, agent)
  line(`→ ${agent.name}（${p.name} · ${p.model}）`)
  try {
    const r = await converse(house, agent, text, { channel: 'cli' })
    if (r.refused) {
      line(`✗ 被出口闸拦下：${r.refused.code} · ${r.refused.reason}`)
    } else {
      line(r.text)
    }
    line('')
    line(
      `  ${r.model.ms}ms · 上下文 ${r.context.systemChars}/${r.context.budget} 字` +
      `${r.context.clipped ? `（裁掉 ${r.context.clipped}）` : ''} · 历史 ${r.context.historyTurns} 轮 · 已记进 journal`,
    )
  } catch (e) {
    die(e.message)
  }
}

// ── doctor ───────────────────────────────────────────────────────────
// 模型也体检：超时/连不上/缺 key 要在 doctor 里看得见，而不是等对话时才炸。
async function probeModel(p) {
  if (!p) return { ok: false, detail: '没有这个模型档' }
  if (p.type === 'mock') return { ok: true, detail: 'mock（不联网，只跑链路）' }
  const base = String(p.baseURL || '')
  if (!base) return { ok: false, detail: '没写 baseURL' }
  const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(base)
  if (p.type === 'openai-compatible' && !p.apiKey && !local) {
    return { ok: false, detail: `${base} · 缺 apiKey（云端接口要 key；本机 llama.cpp/ollama 可以不填）` }
  }
  let u
  try {
    u = new URL(base)
    u.pathname = u.pathname.replace(/\/+$/, '') + '/models'
  } catch {
    return { ok: false, detail: `baseURL 不是合法地址：${base}` }
  }
  try {
    const r = await fetch(u, {
      method: 'GET',
      signal: AbortSignal.timeout(2000),
      headers: p.apiKey ? { authorization: `Bearer ${p.apiKey}` } : {},
    })
    // 401/403 说明「连上了、只是 key 不对」，算警告；连不上也警告——本机模型没起时别把 doctor 变红
    if (r.status === 401 || r.status === 403) return { ok: true, warn: true, detail: `${base} · HTTP ${r.status}（连上了，key 没过）` }
    return { ok: r.status < 500, warn: r.status >= 500, detail: `${base} · HTTP ${r.status}` }
  } catch (e) {
    return { ok: false, warn: true, detail: `${base} 连不上（2 秒超时）：${String(e.message || e).slice(0, 80)}` }
  }
}

async function cmdDoctor() {
  const checks = []
  const cfgPath = join(houseDir, 'house.json')
  checks.push({ name: 'house.json 存在', ok: existsSync(cfgPath), detail: cfgPath })
  if (!existsSync(cfgPath)) return report(checks)

  let house
  try {
    house = loadHouse(houseDir)
    checks.push({ name: 'house.json 能解析', ok: true, detail: `「${house.house.name}」` })
  } catch (e) {
    checks.push({ name: 'house.json 能解析', ok: false, detail: e.message })
    return report(checks)
  }

  const errors = validate(house)
  checks.push({ name: '配置校验', ok: errors.length === 0, detail: errors.join('; ') || '通过' })

  try {
    accessSync(house.memoryRoot, constants.W_OK)
    checks.push({ name: '记忆根可写', ok: true, detail: house.memoryRoot })
  } catch {
    checks.push({ name: '记忆根可写', ok: false, detail: '目录不存在或不可写：' + house.memoryRoot })
  }

  for (const agent of house.agents) {
    const missing = []
    for (const kind of house.memory.drawers) {
      if (!existsSync(join(house.memoryRoot, 'agents', agent.id, `${kind}.md`))) missing.push(kind)
    }
    checks.push({
      name: `${agent.name}(${agent.id}) 抽屉齐`,
      ok: missing.length === 0,
      detail: missing.length ? '缺 ' + missing.join('/') : '齐',
    })
    checks.push({
      name: `${agent.name} 有通道`,
      ok: agent.channels.length > 0,
      detail: agent.channels.join(',') || '没有通道，说不了话',
    })
  }

  for (const c of describeChannels(house)) {
    checks.push({ name: `通道 ${c.name}`, ok: c.status === 'builtin', detail: c.detail })
  }

  const sched = describeScheduler(house)
  checks.push({
    name: '调度后端',
    ok: sched.backend !== 'none',
    detail: sched.label,
  })

  const mp = house.model.providers[house.model.default]
  const pr = await probeModel(mp)
  checks.push({ name: `模型 ${house.model.default}`, ok: pr.ok, warn: pr.warn, detail: pr.detail })

  if (args.json) {
    const bad = checks.filter((c) => !c.ok && !c.warn).length
    line(JSON.stringify({ ok: bad === 0, warnings: checks.filter((c) => c.ok && c.warn).length, checks }, null, 2))
    if (bad) process.exitCode = 1
    return
  }

  report(checks)
}

function report(checks) {
  let bad = 0
  let warn = 0
  for (const c of checks) {
    if (!c.ok && !c.warn) bad++
    if (!c.ok && c.warn) warn++
    const mark = c.ok ? '✓' : c.warn ? '⚠' : '✗'
    line(`${mark} ${c.name}${c.detail ? '  — ' + c.detail : ''}`)
  }
  line('')
  if (bad) line(`${bad} 项不通过` + (warn ? `，另有 ${warn} 项警告` : ''))
  else line(warn ? `全部通过（${warn} 项警告，不影响跑，但对话时会失败）` : '全部通过')
  if (bad) process.exitCode = 1
}


// ── tick（计划任务被调度器叫起来时跑一次）──────────────────────────────
async function cmdTick() {
  const house = loadHouse(houseDir)
  const agentId = args.agent ?? house.agents[0]?.id
  const agent = house.agents.find((a) => a.id === agentId)
  if (!agent) return die(`没有这只 agent：${agentId}`)

  const list = Array.isArray(agent.schedule) ? agent.schedule : agent.schedule ? [agent.schedule] : []
  const taskName = args.task === true || args.task === undefined ? null : String(args.task)
  const item = taskName ? list.find((x) => String(x.name ?? '') === taskName) : list[0]
  if (!item) return die(`${agent.name} 没有这条计划：${taskName ?? '（空的）'}`)

  const prompt = String(item.prompt ?? item.do ?? '').trim()
  if (!prompt) return die(`计划「${item.name ?? taskName}」没写要做什么（prompt）`)

  line(`⏰ ${agent.name} · ${item.name ?? taskName} · ${item.when ?? ''}`)
  try {
    const r = await converse(house, agent, prompt, { channel: 'cli' })
    if (r.refused) {
      line(`✗ 被出口闸拦下：${r.refused.code} · ${r.refused.reason}`)
      process.exitCode = 3
    } else {
      line(r.text)
      line('')
      line(`  ${r.model.ms}ms · 已记进 journal`)
    }
  } catch (e) {
    die(e.message)
  }
}

// ── sched（调度：只看 / 真注册 / 真取消 / 真列举）─────────────────────
function cmdSched() {
  const house = loadHouse(houseDir)
  const backend = resolveBackend(house)
  const ctx = { boot: BOOT_PATH, dir: houseDir }
  const dry = !args.apply
  const adapter = createAdapter(house, { backend, dry, ctx })

  if (args.cancel !== undefined) {
    const id = args.cancel === true ? '' : String(args.cancel)
    if (!id) return die('要取消哪个？--cancel <任务名>（先跑 sched --list 看有哪些）')
    if (!adapter) return die(`这台没有可用的任务表（backend=${backend}）`)
    if (dry) {
      line(`（dry）会执行：${backend} 删除 ${id}；加 --apply 才真删。`)
      return
    }
    const r = adapter.cancel(id)
    if (!r.ok) return die(`取消失败：${r.reason}`)
    line(`✓ 已取消：${id}`)
    return
  }

  if (args.list) {
    if (!adapter) return die(`这台没有可用的任务表（backend=${backend}）`)
    const r = adapter.list()
    if (!r.ok) return die(`列举失败：${r.reason}`)
    if (!r.tasks.length) return line('（任务表里还没有这间屋的任务）')
    for (const t of r.tasks) line(`${t.id}${t.next ? `  下次 ${t.next}` : ''}${t.status ? `  ${t.status}` : ''}`)
    return
  }

  const results = applyPlan(house, { adapter, dry })
  line(`后端：${backend}${dry ? '（dry：只打印会执行的命令，不动系统；加 --apply 才真写）' : ''}`)
  for (const r of results) {
    const mark = r.ok ? '✓' : '✗'
    line(`  ${mark} ${r.id}  ${r.when ?? ''}${r.ok ? '' : `  ${r.reason}`}`)
  }
  if (dry && adapter?.commands) {
    line('')
    for (const c of [...adapter.commands.register, ...adapter.commands.cancel]) {
      line('  $ ' + c.map((x) => (String(x).includes(' ') ? `"${x}"` : String(x))).join(' '))
    }
  }
  if (results.some((r) => !r.ok)) process.exitCode = 1
}
// ── help ─────────────────────────────────────────────────────────────
function cmdHelp() {
  line(`house v0.1  —— 配置驱动的多 agent 宿主骨架

用法：node core/boot.mjs <命令> [--dir <屋目录>]

  init [--name 名称] [--port 端口] [--agent id:名字:角色 ...] [--force] [--wizard]
        在 --dir（默认当前目录）造一间空屋：house.json + 记忆目录 + 空的抽屉
        --wizard：一条命令问四件事（屋名 / 几口人 / 从哪儿说话 / 什么模型），全部可回车跳过
  status [--json]  这间屋现在是什么样（谁、几个抽屉、通道、计划；--json 给程序读）
  agents        列出 agent（一行一只，方便脚本用）
  remember --agent <id> --kind <facts|pending|episodes|journal> --text "…"
  say --agent <id> --text "…"   跟这只说一句话（走模型，过出口闸，记进日记）
  serve [--port 端口]  起内置网页入口（不带 --port 就用 house.json 里的）
  doctor [--json]  体检：配置、目录、抽屉、通道、调度、模型可达性
  tick --agent <id> [--task 名字]   计划任务被调度器叫起来时跑一次（不自己计时）
  sched [--apply] [--list] [--cancel <任务名>]
        调度：默认只打印会执行的命令；--apply 真注册，--list 真列举，--cancel 真取消

设计约束：house.json 是唯一真源；记忆全在 Markdown 里；界面只是视图。`)
}

switch (command) {
  case 'init': await cmdInit(); break
  case 'status': cmdStatus(); break
  case 'agents': cmdAgents(); break
  case 'remember': cmdRemember(); break
  case 'say': await cmdSay(); break
  case 'serve': await cmdServe(); break
  case 'tick': await cmdTick(); break
  case 'sched': cmdSched(); break
  case 'doctor': await cmdDoctor(); break
  case 'help': case '--help': case '-h': cmdHelp(); break
  default:
    die(`不认识的命令：${command}`)
    cmdHelp()
}



