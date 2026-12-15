// 冒烟测试：不联网、不碰真模型，把「造屋 → 体检 → 说一句话」整条链路跑一遍。
// 跑法：node --test test/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkOutbound, deliver } from '../core/deliver.mjs'

const BOOT = fileURLToPath(new URL('../core/boot.mjs', import.meta.url))
const NODE = process.execPath

function run(args) {
  return spawnSync(NODE, [BOOT, ...args], { encoding: 'utf8', timeout: 30000 })
}

function freshHouse() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'house-smoke-'))
  const r = run(['init', '--dir', dir, '--name', '测试屋'])
  assert.equal(r.status, 0, r.stderr)
  return dir
}

// 把模型切成 mock：不联网也能跑通 converse → deliver → 日记
function useMockModel(dir) {
  const file = path.join(dir, 'house.json')
  const house = JSON.parse(readFileSync(file, 'utf8'))
  house.model.default = 'mock'
  house.model.providers.mock = { type: 'mock' }
  writeFileSync(file, JSON.stringify(house, null, 2), 'utf8')
}

test('init 造出 house.json 和记忆抽屉', () => {
  const dir = freshHouse()
  assert.ok(existsSync(path.join(dir, 'house.json')))
  const house = JSON.parse(readFileSync(path.join(dir, 'house.json'), 'utf8'))
  assert.equal(house.house.name, '测试屋')
  const agents = readdirSync(path.join(dir, 'data', 'memory', 'agents'))
  assert.ok(agents.length >= 1, '至少有一只 agent 的抽屉')
  for (const a of agents) {
    for (const f of ['facts.md', 'pending.md', 'episodes.md', 'journal.md']) {
      assert.ok(existsSync(path.join(dir, 'data', 'memory', 'agents', a, f)), `${a} 缺 ${f}`)
    }
  }
})

test('doctor 全过', () => {
  const dir = freshHouse()
  const r = run(['doctor', '--dir', dir])
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /全部通过/)
})

test('mock 模型：说一句话 → 过出口闸 → 记日记', () => {
  const dir = freshHouse()
  useMockModel(dir)
  const r = run(['say', '--dir', dir, '--agent', 'kite', '--text', '今天有点乱，先做什么'])
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /mock/)
  const journal = readFileSync(path.join(dir, 'data', 'memory', 'agents', 'kite', 'journal.md'), 'utf8')
  assert.ok(journal.includes('今天有点乱'), '日记里应该有这次对话')
})

test('出口闸：空串 / 超长 / 没通道名都拦', () => {
  const house = {}
  assert.equal(checkOutbound(house, { text: '  ', channel: 'cli' }).ok, false)
  assert.equal(checkOutbound(house, { text: 'x'.repeat(5000), channel: 'cli' }).ok, false)
  assert.equal(checkOutbound(house, { text: '在', channel: '' }).ok, false)
  assert.equal(checkOutbound(house, { text: '在', channel: 'cli' }).ok, true)
})

test('deliver 是唯一出口：拒绝时带可读原因', async () => {
  const out = await deliver({}, { agent: { id: 'kite' }, channel: 'cli', text: '   ' })
  assert.equal(out.ok, false)
  assert.equal(out.code, 'empty')
  const ok = await deliver({}, { agent: { id: 'kite' }, channel: 'cli', text: '在' })
  assert.equal(ok.ok, true)
})

// 出口闸是进程外可移植件：这里用一个假闸验「按退出码判定」，不依赖 vendor 的具体版本
function stubGuard() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'guard-stub-'))
  const file = path.join(dir, 'stub.mjs')
  writeFileSync(file, `
    import { readFileSync } from 'node:fs'
    const i = process.argv.indexOf('--text')
    const t = process.argv.includes('--stdin')
      ? readFileSync(0, 'utf8')
      : (i >= 0 ? process.argv[i + 1] : '')
    if (t.includes('SECRET')) { console.log(JSON.stringify({ ok: false, rule: 'T-SECRET', reason: '测试禁词' })); process.exit(3) }
    if (t.includes('BADCONF')) { console.log(JSON.stringify({ ok: false, rule: 'G0-BAD-CONFIG', reason: '配置读不了' })); process.exit(2) }
    console.log(JSON.stringify({ ok: true })); process.exit(0)
  `, 'utf8')
  return file
}

test('多轮：第二句带上第一轮历史，聊天记录两份（journal + chat）', () => {
  const dir = freshHouse()
  useMockModel(dir)
  const r1 = run(['say', '--dir', dir, '--agent', 'kite', '--text', '第一句'])
  assert.equal(r1.status, 0, r1.stdout + r1.stderr)
  assert.match(r1.stdout, /历史 0 轮/)
  const r2 = run(['say', '--dir', dir, '--agent', 'kite', '--text', '第二句'])
  assert.equal(r2.status, 0, r2.stdout + r2.stderr)
  assert.match(r2.stdout, /历史 1 轮/)

  const chatFile = path.join(dir, 'data', 'memory', 'agents', 'kite', 'chat', 'cli.jsonl')
  const rows = readFileSync(chatFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(rows.length, 2)
  assert.equal(rows[0].user, '第一句')
  assert.ok(rows[0].reply.includes('收到'))
})

test('多轮：被出口闸拦下的那句不留进上下文', () => {
  const dir = freshHouse()
  useMockModel(dir)
  // 配一个只会拦 SECRET 的假闸
  const file = path.join(dir, 'house.json')
  const house = JSON.parse(readFileSync(file, 'utf8'))
  house.guard = { command: process.execPath, args: [stubGuard()] }
  writeFileSync(file, JSON.stringify(house, null, 2), 'utf8')

  const bad = run(['say', '--dir', dir, '--agent', 'kite', '--text', 'SECRET 一句'])
  assert.equal(bad.status, 0, bad.stdout + bad.stderr)
  assert.match(bad.stdout, /被出口闸拦下/)

  const next = run(['say', '--dir', dir, '--agent', 'kite', '--text', '正常的一句'])
  assert.match(next.stdout, /历史 0 轮/)
})

test('网页多轮：/api/say 两次，/api/history 拿回两条', async () => {
  const dir = freshHouse()
  useMockModel(dir)
  const port = 5300 + Math.floor(Math.random() * 200)
  const file = path.join(dir, 'house.json')
  const house = JSON.parse(readFileSync(file, 'utf8'))
  house.house.port = port
  writeFileSync(file, JSON.stringify(house, null, 2), 'utf8')

  const child = spawn(NODE, [BOOT, 'serve', '--dir', dir], { stdio: ['ignore', 'pipe', 'pipe'] })
  const base = `http://127.0.0.1:${port}`
  try {
    let up = false
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((r) => setTimeout(r, 100))
      try { up = (await fetch(`${base}/api/status`)).ok } catch {}
    }
    assert.ok(up, '网页入口没起来')
    for (const text of ['早上好', '今天做什么']) {
      const r = await (await fetch(`${base}/api/say`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }),
      })).json()
      assert.equal(r.ok, true, JSON.stringify(r))
      assert.equal(r.delivered, true)
    }
    const h = await (await fetch(`${base}/api/history`)).json()
    assert.equal(h.turns.length, 2)
    assert.equal(h.turns[0].user, '早上好')
    assert.equal(h.turns[1].user, '今天做什么')
  } finally {
    child.kill()
  }
})

test('出口闸：exit 3 拦、exit 2 按配置错拦、exit 0 放行', async () => {
  const house = { guard: { command: process.execPath, args: [stubGuard()] } }
  const blocked = await deliver(house, { agent: { id: 'kite' }, channel: 'cli', text: 'api_key: SECRET' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'T-SECRET')

  const badconf = await deliver(house, { agent: { id: 'kite' }, channel: 'cli', text: 'BADCONF' })
  assert.equal(badconf.ok, false)
  assert.equal(badconf.code, 'guard-config')

  const pass = await deliver(house, { agent: { id: 'kite' }, channel: 'cli', text: '收到，我去做' })
  assert.equal(pass.ok, true)
})

test('中长文案走 --stdin：1200 字放行，藏着密钥也拦得住', async () => {
  const house = { guard: { command: process.execPath, args: [stubGuard()] } }
  const longClean = '今天一切照常。'.repeat(170) // 1190 字：超过 800 走 stdin，仍在 2000 字内置上限内
  const clean = await deliver(house, { agent: { id: 'kite' }, channel: 'cli', text: longClean })
  assert.equal(clean.ok, true)

  const longBad = '今天一切照常。'.repeat(170) + ' SECRET: x'
  const bad = await deliver(house, { agent: { id: 'kite' }, channel: 'cli', text: longBad })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'T-SECRET')
})

test('vendor 的真闸：0.1.4 按退出码跑通（enforce 拦密钥 / 放行）', async () => {
  const vendor = fileURLToPath(new URL('../vendor/outbound-guard/bin/check.mjs', import.meta.url))
  if (!existsSync(vendor)) return // 别人只搬 src 时跳过
  const dir = mkdtempSync(path.join(os.tmpdir(), 'guard-real-'))
  const cfg = path.join(dir, 'guard.json')
  writeFileSync(cfg, JSON.stringify({
    channels: { cli: { channel: 'cli', profile: 'internal' } },
    extraRules: [{ id: 'X-NO-SECRET', pattern: '(api[_-]?key|secret|token)\\s*[:=]', flags: 'i', why: '不许贴密钥' }],
  }), 'utf8')
  const house = { guard: { command: process.execPath, args: [vendor], config: cfg } }

  const pass = await deliver(house, { agent: { id: 'kite' }, channel: 'cli', text: '收到，我去做' })
  assert.equal(pass.ok, true, JSON.stringify(pass))

  const blocked = await deliver(house, { agent: { id: 'kite' }, channel: 'cli', text: 'api_key: sk-abc' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'X-NO-SECRET')
})
test('doctor：模型看得见——本机连不上是警告，云端缺 key 是红', () => {
  const dir = freshHouse()
  const file = path.join(dir, 'house.json')
  const house = JSON.parse(readFileSync(file, 'utf8'))
  house.model.providers.local.baseURL = 'http://127.0.0.1:9/v1'
  writeFileSync(file, JSON.stringify(house, null, 2), 'utf8')
  const warn = run(['doctor', '--dir', dir])
  assert.equal(warn.status, 0, warn.stdout + warn.stderr)
  assert.match(warn.stdout, /⚠ 模型 local/)
  assert.match(warn.stdout, /警告/)

  house.model.providers.local.baseURL = 'https://api.example.invalid/v1'
  house.model.providers.local.apiKey = ''
  writeFileSync(file, JSON.stringify(house, null, 2), 'utf8')
  const red = run(['doctor', '--dir', dir])
  assert.equal(red.status, 1, red.stdout + red.stderr)
  assert.match(red.stdout, /✗ 模型 local/)
})
test('status / doctor 有机器视图（--json）', () => {
  const dir = freshHouse()
  useMockModel(dir)
  const s = run(['status', '--dir', dir, '--json'])
  assert.equal(s.status, 0, s.stderr)
  const sj = JSON.parse(s.stdout)
  assert.equal(sj.ok, true)
  assert.equal(sj.house.name, '测试屋')
  assert.equal(sj.agents.length, 2)
  assert.equal(sj.channels.length, 2)

  const d = run(['doctor', '--dir', dir, '--json'])
  assert.equal(d.status, 0, d.stderr)
  const dj = JSON.parse(d.stdout)
  assert.equal(dj.ok, true)
  assert.ok(Array.isArray(dj.checks) && dj.checks.length > 0)
})

// ── 首启向导（v0.5 的第一刀）────────────────────────────────────────────
function wizardInit(answers) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'house-wizard-'))
  const r = spawnSync(NODE, [BOOT, 'init', '--wizard', '--dir', dir], {
    encoding: 'utf8',
    input: answers,
    timeout: 30000,
  })
  return { dir, r }
}

test('向导：全回车走默认（两口人 / 网页+命令行 / 本机模型）', () => {
  const { dir, r } = wizardInit('\n\n\n\n\n')
  assert.equal(r.status, 0, r.stderr)
  const house = JSON.parse(readFileSync(path.join(dir, 'house.json'), 'utf8'))
  assert.equal(house.house.name, path.basename(dir))
  assert.equal(house.agents.length, 2)
  assert.deepEqual(house.channels && Object.keys(house.channels).sort(), ['cli', 'web'])
  assert.equal(house.model.default, 'local')
  const d = run(['doctor', '--dir', dir, '--json'])
  assert.equal(d.status, 0, d.stderr)
})

test('向导：四问都可以改（屋名 / 端口 / 一只 / 只网页 / mock）', () => {
  const { dir, r } = wizardInit('梦里屋\n5410\nkuku:库库:陪聊\n1\n3\n')
  assert.equal(r.status, 0, r.stderr)
  const house = JSON.parse(readFileSync(path.join(dir, 'house.json'), 'utf8'))
  assert.equal(house.house.name, '梦里屋')
  assert.equal(house.house.port, 5410)
  assert.equal(house.agents.length, 1)
  assert.equal(house.agents[0].id, 'kuku')
  assert.deepEqual(Object.keys(house.channels), ['web'])
  assert.equal(house.model.default, 'mock')
  const d = run(['doctor', '--dir', dir, '--json'])
  assert.equal(d.status, 0, d.stderr)
})

test('向导：回答 n 就什么都不写（exit 0，无 house.json）', () => {
  const { dir, r } = wizardInit('\n\n\n\n\nn\n')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(existsSync(path.join(dir, 'house.json')), false)
})

test('向导：id 重复当场拒绝（exit != 0，无 house.json）', () => {
  const { dir, r } = wizardInit('坏屋\n\nsame:甲:值班, same:乙:陪聊\n\n\n')
  assert.notEqual(r.status, 0)
  assert.match(r.stderr + r.stdout, /重复/)
  assert.equal(existsSync(path.join(dir, 'house.json')), false)
})

// ── 调度（v0.4）：注册 / 取消 / 列举 ────────────────────────────────────
import { createAdapter, taskId, applyPlan } from '../core/scheduler.mjs'

function fakeHouse() {
  return {
    house: { name: '测试屋', port: 5190 },
    scheduler: { backend: 'schtasks' },
    agents: [{ id: 'kite', name: '小风', schedule: [{ name: '早安', when: '07:30', prompt: '挑一件事' }] }],
  }
}

test('调度：schtasks 的 /Create 参数正确，失败会把原因带回来', () => {
  const calls = []
  const okRunner = (cmd, argv) => { calls.push([cmd, ...argv]); return { code: 0, stdout: '', stderr: '' } }
  const a = createAdapter(fakeHouse(), { backend: 'schtasks', runner: okRunner, ctx: { boot: 'C:\\b.mjs', dir: 'C:\\h' } })
  const r = a.register({ agent: 'kite', name: '早安', when: '07:30' })
  assert.equal(r.ok, true)
  const argv = calls[0]
  assert.equal(argv[0], 'schtasks')
  assert.ok(argv.includes('/Create') && argv.includes('/SC') && argv.includes('DAILY'))
  assert.equal(argv[argv.indexOf('/ST') + 1], '07:30')
  assert.match(argv[argv.indexOf('/TR') + 1], /tick --dir "C:\\h" --agent kite --task "早安"/)

  const bad = createAdapter(fakeHouse(), { backend: 'schtasks', runner: () => ({ code: 1, stdout: '', stderr: '拒绝访问' }) })
  const rb = bad.register({ agent: 'kite', name: '早安', when: '07:30' })
  assert.equal(rb.ok, false)
  assert.match(rb.reason, /拒绝访问/)
})

test('调度：cron 注册追加一行、取消删掉、列举能读回来', () => {
  let table = '0 3 * * * /usr/bin/backup\n'
  const runner = (cmd, argv, input) => {
    if (argv[0] === '-l') return { code: 0, stdout: table, stderr: '' }
    if (argv[0] === '-') { table = String(input); return { code: 0, stdout: '', stderr: '' } }
    return { code: 1, stdout: '', stderr: 'unexpected' }
  }
  const a = createAdapter(fakeHouse(), { backend: 'cron', runner, ctx: { boot: '/b.mjs', dir: '/h' } })
  const r = a.register({ agent: 'kite', name: '早安', when: '07:30' })
  assert.equal(r.ok, true)
  assert.match(table, /30 7 \* \* \*/)
  assert.match(table, new RegExp(`# ${taskId(fakeHouse(), { agent: 'kite', name: '早安' })}`))
  assert.match(table, /backup/, '别的行不能被冲掉')

  const list = a.list()
  assert.equal(list.ok, true)
  assert.equal(list.tasks.length, 1)

  const c = a.cancel(list.tasks[0].id)
  assert.equal(c.ok, true)
  assert.doesNotMatch(table, /30 7 \* \* \*/)
  assert.match(table, /backup/)
  assert.equal(a.list().tasks.length, 0)
})

test('调度：cron 取消按行尾整条标记匹配，不会连带删掉名字是前缀的任务', () => {
  const house = fakeHouse()
  const id1 = taskId(house, { agent: 'kite', name: 'daily' })
  const id2 = taskId(house, { agent: 'kite', name: 'daily-2' })
  let table = `0 1 * * * node tick --agent kite --task daily # ${id1}\n0 2 * * * node tick --agent kite --task daily-2 # ${id2}\n`
  const runner = (cmd, argv, input) => {
    if (argv[0] === '-l') return { code: 0, stdout: table, stderr: '' }
    if (argv[0] === '-') { table = String(input); return { code: 0, stdout: '', stderr: '' } }
    return { code: 1, stdout: '', stderr: 'unexpected' }
  }
  const a = createAdapter(house, { backend: 'cron', runner })
  const c = a.cancel(id1)
  assert.equal(c.ok, true)
  assert.doesNotMatch(table, new RegExp(`# ${id1}$`, 'm'))
  assert.match(table, new RegExp(`# ${id2}$`, 'm'), 'daily-2 不能被 daily 连带删掉')
})

test('调度：cron 重注册同名任务只替换自己那行，前缀相同的另一行留着', () => {
  const house = fakeHouse()
  const id1 = taskId(house, { agent: 'kite', name: 'daily' })
  const id2 = taskId(house, { agent: 'kite', name: 'daily-2' })
  let table = `0 1 * * * old # ${id1}\n0 2 * * * keep # ${id2}\n`
  const runner = (cmd, argv, input) => {
    if (argv[0] === '-l') return { code: 0, stdout: table, stderr: '' }
    if (argv[0] === '-') { table = String(input); return { code: 0, stdout: '', stderr: '' } }
    return { code: 1, stdout: '', stderr: 'unexpected' }
  }
  const a = createAdapter(house, { backend: 'cron', runner, ctx: { boot: '/b.mjs', dir: '/h' } })
  const r = a.register({ agent: 'kite', name: 'daily', when: '08:00' })
  assert.equal(r.ok, true)
  assert.match(table, /0 8 \* \* \*/)
  assert.match(table, new RegExp(`# ${id2}$`, 'm'))
  const same = table.split(/\r?\n/).filter((l) => l.trimEnd().endsWith(`# ${id1}`))
  assert.equal(same.length, 1, '同名任务只该有一条')
})

test('调度：applyPlan 的 dry 只记账，不执行', () => {
  const house = fakeHouse()
  const a = createAdapter(house, { backend: 'schtasks', dry: true, ctx: { boot: 'C:\\b.mjs', dir: 'C:\\h' } })
  const res = applyPlan(house, { adapter: a, dry: true })
  assert.equal(res.length, 1)
  assert.equal(res[0].dry, true)
  assert.equal(a.commands.register.length, 1)
  assert.ok(a.commands.register[0].includes('/Create'))
})

test('CLI：sched 默认 dry 只打印命令；tick 按计划跑一次（mock）', () => {
  const dir = freshHouse()
  const s = run(['sched', '--dir', dir])
  assert.equal(s.status, 0, s.stderr)
  assert.match(s.stdout, /dry/)
  assert.match(s.stdout, /\$ schtasks \/Create/)
  const l = run(['sched', '--dir', dir, '--list'])
  assert.equal(l.status, 0, l.stderr)
  assert.match(l.stdout, /还没有这间屋的任务/)

  useMockModel(dir)
  const t = run(['tick', '--dir', dir, '--agent', 'kite', '--task', '早安'])
  assert.equal(t.status, 0, t.stderr)
  assert.match(t.stdout, /⏰/)
})
