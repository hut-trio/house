// 记忆层：每只 agent 一个抽屉，共享层一份，私聊层一份。
// 全部是 Markdown，可读、可改、可 grep——界面只是这些文件的视图。

import {
  existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, readdirSync,
} from 'node:fs'
import { join } from 'node:path'

export const SHARED_FILES = {
  board: { kind: 'board', title: '规矩板' },
  chronology: { kind: 'chronology', title: '年表' },
  'room-memory': { kind: 'room-memory', title: '公共事件' },
}

const DRAWER_TITLES = {
  facts: '记下的事实',
  pending: '待确认',
  episodes: '说过的话',
  journal: '日记',
}

export function now() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function header({ layer, owner, kind, title }) {
  return [
    '---',
    `layer: ${layer}`,
    `owner: ${owner}`,
    `kind: ${kind}`,
    `updated: ${now()}`,
    '---',
    '',
    `# ${title}`,
    '',
  ].join('\n')
}

function seed(file, meta) {
  if (!existsSync(file)) {
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, header(meta), 'utf8')
    return true
  }
  return false
}

/** 按配置把整间屋的目录和空抽屉造出来（幂等）。 */
export function ensureHouse(house) {
  const created = []
  const mem = house.memoryRoot

  for (const dir of ['', 'agents', 'shared', 'private', 'personas']) {
    mkdirSync(join(mem, dir), { recursive: true })
  }

  for (const [base, meta] of Object.entries(SHARED_FILES)) {
    if (seed(join(mem, 'shared', `${base}.md`), {
      layer: 'shared', owner: 'shared', kind: meta.kind, title: meta.title,
    })) created.push(`shared/${base}.md`)
  }

  for (const agent of house.agents) {
    const dir = join(mem, 'agents', agent.id)
    mkdirSync(dir, { recursive: true })
    for (const kind of house.memory.drawers) {
      if (seed(join(dir, `${kind}.md`), {
        layer: 'agent',
        owner: agent.id,
        kind,
        title: `${agent.name} · ${DRAWER_TITLES[kind] ?? kind}`,
      })) created.push(`agents/${agent.id}/${kind}.md`)
    }
    if (seed(join(mem, 'private', `${agent.id}.md`), {
      layer: 'private', owner: agent.id, kind: 'private', title: `${agent.name} · 私人房间`,
    })) created.push(`private/${agent.id}.md`)

    const persona = join(mem, 'personas', `${agent.id}.md`)
    if (!existsSync(persona)) {
      mkdirSync(join(mem, 'personas'), { recursive: true })
      writeFileSync(
        persona,
        header({
          layer: 'agent', owner: agent.id, kind: 'persona', title: `${agent.name} · 人设`,
        }) +
          `我是${agent.name}，这间屋里的${agent.role}。\n\n` +
          `（人设还没写。下面这几句是占位的，改掉它——\n` +
          `  它是这只 agent 说话的全部底子：口气、习惯、在意什么、不做什么。\n` +
          `  写三十个字比写三千字有用。）\n`,
        'utf8',
      )
      created.push(`personas/${agent.id}.md`)
    }
  }

  return created
}

export function drawerPath(house, agentId, kind) {
  if (!house.memory.drawers.includes(kind)) {
    throw new Error(`未知的抽屉 "${kind}"，可选：${house.memory.drawers.join(' / ')}`)
  }
  return join(house.memoryRoot, 'agents', agentId, `${kind}.md`)
}

/** 往某个抽屉追加一条：`- 2026-12-07 17:50 · 内容` */
export function remember(house, agentId, kind, text) {
  if (!house.agents.some((a) => a.id === agentId)) {
    throw new Error(`没有这只 agent：${agentId}`)
  }
  const file = drawerPath(house, agentId, kind)
  if (!existsSync(file)) ensureHouse(house)
  const line = `- ${now()} · ${String(text).trim()}\n`
  appendFileSync(file, line, 'utf8')
  return { file, line }
}

function countLines(file) {
  if (!existsSync(file)) return 0
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('- ') || (l.startsWith('## ') && !l.includes('· 私人房间')))
    .length
}

export function countEntries(file) {
  return countLines(file)
}

/** 一间屋的体检：谁有哪个抽屉、各有多少条。 */
export function inventory(house) {
  const rows = []
  for (const agent of house.agents) {
    const row = { id: agent.id, name: agent.name, role: agent.role, drawers: {}, private: 0 }
    for (const kind of house.memory.drawers) {
      row.drawers[kind] = countLines(join(house.memoryRoot, 'agents', agent.id, `${kind}.md`))
    }
    row.private = countLines(join(house.memoryRoot, 'private', `${agent.id}.md`))
    rows.push(row)
  }
  const shared = {}
  for (const base of Object.keys(SHARED_FILES)) {
    shared[base] = countLines(join(house.memoryRoot, 'shared', `${base}.md`))
  }
  return { agents: rows, shared }
}

export function listFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
}
