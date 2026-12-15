// 网页门面的装配层：模板（page.html）+ 样式（style.css）+ 脚本（app.js），
// 这里只把数据填进模板。channels.mjs 只负责调用 renderPage()。
//
// 为什么是内联而不是三个静态请求：这一页要能在手机上一秒打开、断网也不丢样式，
// 而且整条链路没有依赖、没有构建步骤。源文件仍然是分开的三份，改哪份改哪份。

import { readFileSync, existsSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inventory } from '../../core/memory.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

const esc = (s) =>
  String(s ?? '').replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c])

/** 只替换一遍：填进去的内容里就算有 {{x}} 也不会被再替换一次。 */
function fill(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key) =>
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : whole,
  )
}

/** 嵌进 <script type="application/json"> 的 JSON：把 < 转义掉，防止提前闭合标签。 */
function safeJson(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '')
}

function readAsset(file) {
  try {
    return readFileSync(join(HERE, file), 'utf8')
  } catch (e) {
    throw new Error(`网页门面缺文件 ui/web/${file}：${e.message}`)
  }
}

function personaOf(house, agent) {
  const file = join(house.memoryRoot, 'personas', `${agent.id}.md`)
  if (!existsSync(file)) return '（还没写人设）'
  // 前 6 行是 frontmatter（layer/owner/kind/updated…），正文从第 7 行起
  return readFileSync(file, 'utf8').split('\n').slice(6).join('\n').trim() || '（还没写人设）'
}

function rosterRows(house) {
  const inv = inventory(house)
  return inv.agents
    .map(
      (a) => `<tr>
            <td data-label="谁">${esc(a.name)}</td>
            <td data-label="id"><code>${esc(a.id)}</code></td>
            <td data-label="角色">${esc(a.role)}</td>
            <td data-label="事实">${a.drawers.facts}</td>
            <td data-label="待确认">${a.drawers.pending}</td>
            <td data-label="原话">${a.drawers.episodes}</td>
          </tr>`,
    )
    .join('\n')
}

/**
 * 渲染这一只 agent 的网页。
 * @param {object} house 已规范化的屋配置
 * @param {object} agent 这只 agent
 * @returns {string} 完整 HTML
 */
export function renderPage(house, agent) {
  return fill(readAsset('page.html'), {
    title: esc(house.house.name),
    style: readAsset('style.css'),
    houseName: esc(house.house.name),
    memoryRoot: esc(relative(process.cwd(), house.memoryRoot) || '.'),
    agentName: esc(agent.name),
    persona: esc(personaOf(house, agent)),
    rows: rosterRows(house),
    boot: safeJson({
      agentName: agent.name,
      houseName: house.house.name,
      endpoint: '/api/say',
      historyEndpoint: '/api/history',
    }),
    script: readAsset('app.js'),
  })
}
