// 网页门面的浏览器验收：真开一个无头 Chrome，在若干宽度下量「有没有横向滚动」，
// 再把视口高度压低（模拟键盘弹出）量「输入框还在不在屏内」。
//
// 跑法：node test/web-mobile.mjs [http://127.0.0.1:5199/]
// 需要本机有 Chrome / Edge；找不到就退出码 2（跳过，不算失败）。
//
// 只用 Node 自带的 WebSocket（Node ≥ 22）和 fetch，不加依赖。

import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const URL_UNDER_TEST = process.argv[2] || 'http://127.0.0.1:5199/'
const PORT = 9333

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean)

const browser = CANDIDATES.find((p) => existsSync(p))
if (!browser) {
  console.log('skip: 本机没有 Chrome / Edge')
  process.exit(2)
}

const profile = mkdtempSync(path.join(os.tmpdir(), 'house-web-check-'))
const child = spawn(
  browser,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${PORT}`,
    '--window-size=375,800',
    'about:blank',
  ],
  { stdio: 'ignore', windowsHide: true },
)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function endpoint() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`)
      const j = await r.json()
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl
    } catch {}
    await sleep(150)
  }
  throw new Error('Chrome 的调试端口没起来')
}

class CDP {
  constructor(ws) {
    this.ws = ws
    this.id = 0
    this.waits = new Map()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && this.waits.has(msg.id)) {
        const { resolve, reject } = this.waits.get(msg.id)
        this.waits.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      }
    })
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    this.ws.send(JSON.stringify(payload))
    return new Promise((resolve, reject) => {
      this.waits.set(id, { resolve, reject })
      setTimeout(() => {
        if (this.waits.has(id)) {
          this.waits.delete(id)
          reject(new Error(`超时：${method}`))
        }
      }, 20000)
    })
  }
}

const MEASURE = `(() => {
  const vw = window.innerWidth;
  const doc = document.documentElement;
  const wide = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const style = getComputedStyle(el);
    if (style.position === 'fixed') continue;
    if (r.right > vw + 0.5 || r.left < -0.5) {
      wide.push({ tag: el.tagName.toLowerCase(), cls: el.className && String(el.className).slice(0, 40), left: Math.round(r.left), right: Math.round(r.right) });
    }
  }
  const c = document.querySelector('.composer');
  const i = document.querySelector('#q');
  const cr = c ? c.getBoundingClientRect() : null;
  const ir = i ? i.getBoundingClientRect() : null;
  return {
    innerWidth: vw,
    innerHeight: window.innerHeight,
    visualHeight: window.visualViewport ? Math.round(window.visualViewport.height) : null,
    scrollWidth: doc.scrollWidth,
    clientWidth: doc.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
    scrollY: window.scrollY,
    docScrollHeight: doc.scrollHeight,
    wideCount: wide.length,
    wide: wide.slice(0, 6),
    composerTop: cr ? Math.round(cr.top) : null,
    composerBottom: cr ? Math.round(cr.bottom) : null,
    inputBottom: ir ? Math.round(ir.bottom) : null,
    inputHeight: ir ? Math.round(ir.height) : null,
    focused: document.activeElement === i,
  };
})()`

const results = []
let failed = 0

function check(name, ok, detail) {
  results.push(`${ok ? '✓' : '✗'} ${name}${detail ? '  — ' + detail : ''}`)
  if (!ok) failed++
}

try {
  const wsUrl = await endpoint()
  const ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true })
    ws.addEventListener('error', () => rej(new Error('WebSocket 连不上')), { once: true })
  })
  const cdp = new CDP(ws)

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  await cdp.send('Page.enable', {}, sessionId)
  await cdp.send('Runtime.enable', {}, sessionId)

  async function load(width, height) {
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width, height, deviceScaleFactor: 2, mobile: true },
      sessionId,
    )
    await cdp.send('Page.navigate', { url: URL_UNDER_TEST }, sessionId)
    await sleep(700)
  }

  async function evaluate(expr) {
    const r = await cdp.send(
      'Runtime.evaluate',
      { expression: expr, returnByValue: true, awaitPromise: true },
      sessionId,
    )
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text)
    return r.result.value
  }

  for (const width of [320, 375, 414, 768, 1280]) {
    await load(width, 800)
    const guard = await evaluate(`({ q: !!document.querySelector('#q'), composer: !!document.querySelector('.composer'), title: document.title, body: document.body ? document.body.innerText.slice(0, 80) : '' })`)
    if (!guard.q || !guard.composer) {
      throw new Error(`页面没加载出输入框（#q/.composer 不存在）：${URL_UNDER_TEST} —— serve 起来了吗？body=${JSON.stringify(guard.body)}`)
    }
    const m = await evaluate(MEASURE)
    check(
      `${width}px · 页面没有横向溢出`,
      m.scrollWidth <= m.clientWidth && m.wideCount === 0,
      `scrollWidth=${m.scrollWidth} clientWidth=${m.clientWidth} 越界元素=${m.wideCount}${m.wide.length ? ' ' + JSON.stringify(m.wide) : ''}`,
    )
    check(
      `${width}px · 输入框在首屏内`,
      m.composerBottom !== null && m.composerBottom <= m.innerHeight + 0.5,
      `composerBottom=${m.composerBottom} innerHeight=${m.innerHeight}`,
    )
  }

  // 键盘弹出：把可视高度压到 380（大多数安卓键盘占掉近一半屏），
  // 并且真的 focus 一下输入框，看它还在不在屏里、页面有没有被顶出去。
  await load(375, 800)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 380, deviceScaleFactor: 2, mobile: true }, sessionId)
  await evaluate(`document.querySelector('#q').focus()`)
  await sleep(600)
  const k = await evaluate(MEASURE)
  check(
    '375×380（键盘弹起）· 输入框没被顶出屏幕',
    k.inputBottom !== null && k.inputBottom <= k.innerHeight + 0.5 && k.composerBottom <= k.innerHeight + 0.5,
    `inputBottom=${k.inputBottom} composerBottom=${k.composerBottom} innerHeight=${k.innerHeight} visual=${k.visualHeight}`,
  )
  check(
    '375×380（键盘弹起）· 页面没被顶出可视区',
    k.scrollY === 0 && k.docScrollHeight <= k.innerHeight + 1,
    `scrollY=${k.scrollY} docScrollHeight=${k.docScrollHeight} innerHeight=${k.innerHeight}`,
  )
  check('375×380 · 输入框真的拿到了焦点', k.focused === true, `focused=${k.focused}`)
  check(
    '375×380 · 仍然没有横向溢出',
    k.scrollWidth <= k.clientWidth && k.wideCount === 0,
    `scrollWidth=${k.scrollWidth} clientWidth=${k.clientWidth} 越界元素=${k.wideCount}`,
  )

  // 桌面宽度下把「住着谁」展开着，别把信息藏起来
  await load(1280, 900)
  const deskOpen = await evaluate(`document.getElementById('panel').open`)
  check('1280px · 默认展开名单', deskOpen === true, `open=${deskOpen}`)
  await load(375, 800)
  const phoneOpen = await evaluate(`document.getElementById('panel').open`)
  check('375px · 名单默认收起（先给对话留地方）', phoneOpen === false, `open=${phoneOpen}`)

  // 真在页面上聊一句（要模型在线；加 --chat 才跑，不受 --model 影响的纯界面链路）
  if (process.argv.includes('--chat')) {
    await load(375, 800)
    await sleep(500) // 先让上一段历史渲染完，后面的计数才干净
    const before = await evaluate(`document.querySelectorAll('.bubble.you').length`)
    await evaluate(`(() => {
      const i = document.querySelector('#q');
      i.value = '页面上的第一句：门面拆出来了';
      i.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#go').click();
      return true;
    })()`)
    let bubbles = before
    for (let i = 0; i < 40; i++) {
      await sleep(250)
      bubbles = await evaluate(`document.querySelectorAll('.bubble.you').length`)
      if (bubbles > before) break
    }
    const said = await evaluate(
      `(() => { const all = document.querySelectorAll('.bubble.you'); const b = all[all.length - 1]; return b ? { who: b.querySelector('.who').textContent, body: b.querySelector('.body').textContent } : null })()`,
    )
    check(
      '375px · 页面里能聊一句（发出去 → 眼前多出一个回复气泡）',
      bubbles > before && said && said.body && said.body.trim().length > 0,
      `${before} → ${bubbles} 个回复；最后一条 ${said ? said.who + ' → ' + String(said.body).slice(0, 30) : '无'}`,
    )
  }

  // 顺手留一张 375px 的截图（--shot=<path>），给文档和评审看。
  // 带 --chat 时先聊一句再拍，截出来就是「真的在用」的样子。
  const shotArg = process.argv.find((a) => a.startsWith('--shot='))
  if (shotArg) {
    const out = path.resolve(shotArg.slice('--shot='.length))
    await load(375, 812)
    if (process.argv.includes('--chat')) {
      await evaluate(`(() => {
        const i = document.querySelector('#q');
        i.value = '手机上也说一句：375 宽不横着滚吧？';
        i.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#go').click();
        return true;
      })()`)
      for (let i = 0; i < 40; i++) {
        await sleep(250)
        if (await evaluate(`document.querySelectorAll('.bubble.you').length`)) break
      }
    }
    await sleep(300)
    const { data } = await cdp.send(
      'Page.captureScreenshot',
      { format: 'png', captureBeyondViewport: false },
      sessionId,
    )
    writeFileSync(out, Buffer.from(data, 'base64'))
    results.push(`· 截图：${out}`)
  }

  console.log(results.join('\n'))
  console.log(failed ? `\n${failed} 项不通过` : '\n全部通过')
  ws.close()
} catch (e) {
  console.log(results.join('\n'))
  console.error('\n✗ 检查本身出错：' + e.message)
  failed++
} finally {
  child.kill()
  await sleep(300)
  try {
    rmSync(profile, { recursive: true, force: true })
  } catch {}
}

process.exitCode = failed ? 1 : 0
