// 一条命令跑完移动端验收：自己起 demo 屋的 serve（随机空端口），跑 web-mobile.mjs，收工。
// 为什么要有它：web-mobile 默认打 127.0.0.1:5199，没 serve 时页面是空的，
// 单独 `npm run test:mobile` 会得到一行看不懂的 ✗（composerBottom=null）。
import { spawn } from 'node:child_process'
import net from 'node:net'

const NODE = process.execPath

/** 选一个真的能绑上的空端口：随机端口会撞上本机别的服务（比如 5201 上的房间页），
 *  撞上时 serve 起不来，但 waitUp 会拿到别人的 200，测试就打在别人的页面上。 */
async function freePort() {
  for (let i = 0; i < 50; i++) {
    const p = 5200 + Math.floor(Math.random() * 300)
    const ok = await new Promise((res) => {
      const s = net.createServer()
      s.once('error', () => res(false))
      s.listen(p, '127.0.0.1', () => s.close(() => res(true)))
    })
    if (ok) return p
  }
  throw new Error('找不到空端口（5200-5499 都占着）')
}

const PORT = await freePort()
const URL = `http://127.0.0.1:${PORT}/`

const srv = spawn(NODE, ['core/boot.mjs', 'serve', '--dir', 'demo', '--port', String(PORT)], { stdio: 'ignore' })
let dead = false
let srvExited = null
srv.on('exit', (code) => { srvExited = code ?? 1 })

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    if (srvExited !== null) return false
    try {
      const r = await fetch(URL, { signal: AbortSignal.timeout(1000) })
      // 只认「我们那间屋」的页面：别人的服务也可能占着这个端口并回 200。
      const body = await r.text()
      if (r.ok && body.includes('id="house-boot"')) return true
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

function cleanup() {
  if (!dead) { dead = true; try { srv.kill() } catch {} }
}

process.on('exit', cleanup)
process.on('SIGINT', () => { cleanup(); process.exit(130) })

if (!(await waitUp())) {
  const why = srvExited !== null ? `serve 退出了（code ${srvExited}）` : '60 次探测都没等到页面'
  console.error(`${why}：${URL}\n先手动跑一句看报错：node core/boot.mjs serve --dir demo --port ${PORT}`)
  cleanup()
  process.exit(1)
}

const t = spawn(NODE, ['test/web-mobile.mjs', URL], { stdio: 'inherit' })
t.on('exit', (code) => { cleanup(); process.exit(code ?? 1) })
