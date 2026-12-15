// 网页门面的行为：发一句、收一句，外加手机键盘的适配。
// 这里不拼 HTML 字符串，也不碰 core/ ——数据只有一份，在服务端；这边只是视图的行为。
;(function () {
  'use strict'

  const boot = JSON.parse(document.getElementById('house-boot').textContent || '{}')
  const NAME = boot.agentName || '它'
  const ENDPOINT = boot.endpoint || '/api/say'
  const HISTORY = boot.historyEndpoint || '/api/history'

  const app = document.getElementById('app')
  const scroller = document.getElementById('scroller')
  const log = document.getElementById('log')
  const form = document.getElementById('f')
  const input = document.getElementById('q')
  const btn = document.getElementById('go')
  const panel = document.getElementById('panel')

  // ── 手机键盘：整页高度跟着「可视区域」走 ────────────────────────────
  // 默认 100dvh 在 iOS Safari 上不会因键盘缩小，底部输入条会被键盘盖住。
  // visualViewport 给的是真正看得见的那块，用它的高度顶上去，输入条就一直在屏内。
  const vv = window.visualViewport

  function fitViewport() {
    const h = Math.round(vv ? vv.height : window.innerHeight)
    if (h > 0) app.style.setProperty('--app-h', h + 'px')
    // 页面本身不滚动；万一浏览器为了露出光标把整页顶上去，拉回来
    if (window.scrollY !== 0) window.scrollTo(0, 0)
    if (document.documentElement.scrollTop) document.documentElement.scrollTop = 0
  }

  // 键盘弹出时浏览器会连着改好几次可视高度，还会先滚动再缩高度；
  // 只挂事件会碰上「事件先到、滚动后到」的先后颠倒。所以focus/变化后
  // 短时间（约 900ms）每帧校准一次，谁先谁后都拉得回来。
  let settleRaf = 0
  function settle(duration = 900) {
    cancelAnimationFrame(settleRaf)
    const until = performance.now() + duration
    const tick = () => {
      fitViewport()
      if (performance.now() < until) settleRaf = requestAnimationFrame(tick)
    }
    tick()
  }

  if (vv) {
    fitViewport()
    vv.addEventListener('resize', () => settle())
    vv.addEventListener('scroll', () => settle(200))
    window.addEventListener('orientationchange', () => settle(1200))
  }
  window.addEventListener('resize', () => settle())

  // 键盘收起 / 弹出后，把最后一条消息和输入条都留在可见处
  input.addEventListener('focus', () => {
    settle()
    setTimeout(() => {
      scrollToEnd()
      form.scrollIntoView({ block: 'nearest' })
      settle(400)
    }, 320)
  })

  // ── 消息 ────────────────────────────────────────────────────────────
  function scrollToEnd() {
    const el = scroller
    if (el) el.scrollTop = el.scrollHeight
  }

  function bubble(cls, who, text) {
    const d = document.createElement('div')
    d.className = 'bubble ' + cls
    const w = document.createElement('div')
    w.className = 'who'
    w.textContent = who
    const b = document.createElement('div')
    b.className = 'body'
    b.textContent = text
    d.appendChild(w)
    d.appendChild(b)
    log.appendChild(d)
    requestAnimationFrame(scrollToEnd)
    return d
  }

  function ms(msVal) {
    if (!msVal) return ''
    return msVal >= 1000 ? (msVal / 1000).toFixed(1) + 's' : msVal + 'ms'
  }

  // ── 发送 ────────────────────────────────────────────────────────────
  let busy = false

  async function send(text) {
    if (!text || busy) return
    busy = true
    btn.disabled = true
    bubble('me', '我', text)
    try {
      const r = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }),
      })
      let data
      try {
        data = await r.json()
      } catch {
        throw new Error('服务端没回 JSON（HTTP ' + r.status + '）')
      }
      if (data.ok) {
        if (data.delivered === false) {
          bubble('you err', '没发出去', (data.refused && data.refused.reason) || '被出口闸拦下了')
        } else {
          const took = data.model ? ms(data.model.ms) : ''
          bubble('you', NAME + (took ? ' · ' + took : ''), data.text)
        }
      } else {
        const why = data.error || (data.refused && data.refused.reason) || '未知错误'
        bubble('you err', '出错了', why)
      }
    } catch (err) {
      bubble('you err', '出错了', String(err && err.message ? err.message : err))
    } finally {
      busy = false
      btn.disabled = false
      input.focus()
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const text = input.value.trim()
    if (!text || busy) return
    input.value = ''
    send(text)
  })

  // ── 上次聊到哪了：把最近几轮从服务端拿回来（同一份文件，不是浏览器里的副本）──
  // 拿不到就当是新的一天：不报错，也不挡输入。
  async function loadHistory() {
    try {
      const r = await fetch(HISTORY, { headers: { accept: 'application/json' } })
      if (!r.ok) return
      const d = await r.json()
      if (!d || !d.ok || !Array.isArray(d.turns)) return
      for (const t of d.turns) {
        if (t.user) bubble('me', '我', t.user)
        if (t.reply) bubble('you', NAME, t.reply)
      }
    } catch {
      /* 历史读不到不影响说话 */
    }
  }

  // ── 首屏：窄屏把「这间屋现在住着谁」收起来，先给对话留地方 ──────────
  if (panel && window.matchMedia && window.matchMedia('(max-width: 34rem)').matches) {
    panel.removeAttribute('open')
  }

  scrollToEnd()
  loadHistory().then(scrollToEnd)
})()

