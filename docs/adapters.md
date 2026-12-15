# 怎么接一个新通道

通道 = 一只 agent 从哪儿说话。最典型的是 QQ、抖音、微信、飞书、邮件、Webhook。

## 契约

一个通道就是一个对象：

```js
export default {
  type: 'my-channel',                        // 配置里 channels.<名>.type 写这个
  describe: () => '一句话说清它是什么',       // 状态页 / doctor 用它
  async start({ house, config, agent }) {    // 启动；config 是这个通道的配置
    return { /* 启动结果，比如实际端口 */ }
  },
  async stop() {},                           // 收尾（可以不写）
}
```

然后在配置里挂上：

```json
{
  "channels": { "qq": { "type": "qq", "bot": 123456 } },
  "agents": [{ "id": "kite", "name": "小风", "channels": ["qq"] }]
}
```

没实现的类型不会被静默忽略：`status` 报 `missing-adapter`，`doctor` 记一条 ✗。

## 内核的出口：deliver()

**所有往外说的话，只从这个函数出去。** 通道拿到内核的回复后调它，自己不判、不重试、不自己发。

```js
// core/deliver.mjs
deliver(house, { agent, channel, text, meta })
// 放行  → { ok: true,  text, agent, channel, at, guard?, meta }
// 拦下  → { ok: false, code, reason, agent, channel }
```

- **不抛异常。** 被拦下也是正常返回值：`ok:false` + `code`（规则代号）+ `reason`（人话）。
  `code` 可能是内置的三件窄事（`empty` / `no-channel` / `too-long`），闸自己的规则号（如 `X-NO-SECRET`），
  或闸没跑起来（`guard-config` / `guard-error`）。通道见到 `ok:false` 就别发，把 `code` 记下来。
- **两道顺序**：内置三件窄事（空串 / 超长 / 没通道名）→ 进程外闸（`house.json` 里配了 `guard` 才跑）。
  闸崩了、超时、找不到，一律按拦下（fail-closed）——宁可少发一句，不给「闸坏了就照发」的口子。
- **一个通道一份出口**。如果通道自己再挂一道，就会出现两份判断逻辑；哪天规则不同，没人知道该信哪份。
- **入参只有文本边界**：`text` 是字符串，`meta` 只放结构化的小字段（`kind` / `target` 等），不塞对象或连接。

## 四条硬规矩

1. **只走文本边界。** 通道和内核之间传字符串（消息体、事件），不 import 对方的内部模块。想复用的东西下沉到内核，不要横向 import。
2. **不吞错。** 连不上就抛，交给 `doctor` 和状态页去显示；悄悄失败比连不上更坏。
3. **幂等。** 同一条外部消息重复投递，不能变成两条记忆。
4. **不碰别人的抽屉。** 通道只负责进出，写到哪只 agent 的哪个抽屉，由内核决定。

## 最小例子：一个 HTTP 通道

```js
// channels/http-adapter.mjs
import { createServer } from 'node:http'

export default {
  type: 'http',
  describe: () => 'HTTP 回调入口',
  async start({ config, agent }) {
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') return res.writeHead(405).end()
      const body = await new Promise((ok) => {
        let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => ok(s))
      })
      // 这里的 body 交给内核：core/deliver.mjs（通道只调它，不自己发）
      // 真实签名见下面「内核的出口：deliver()」
      res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
      console.log(`[${agent.id}] 收到：${body}`)
    })
    await new Promise((ok) => server.listen(config.port ?? 5200, '127.0.0.1', ok))
    return { port: config.port ?? 5200 }
  },
}
```

## 和别的通道对接时的建议

- **能 spawn 就别 import。** 别人写的桥（比如现成的 QQ 桥）当黑盒用：起进程、喂 stdin、读 stdout。
- **长正文走 `--stdin` / `--file`。** 命令行参数有长度上限，整段卡片文案别塞 `--text`。
- **先跑 dry。** 通道接上以后，先让它只打印不投递，确认收到了什么、在哪一步断的。
- **给状态页留一行。** `describe()` 写人话：谁、从哪来、现在通不通。

## QQ 怎么接（示例：`adapters/qq/`）

现成的 QQ 桥（NapCat / OneBot v11）当黑盒用：**起进程、喂文本、读文本**，不 import 内核。

```
QQ ──上报──▶ NapCat ──HTTP POST──▶ adapters/qq ──spawn──▶ core/boot.mjs say
                                        ◀──stdout（一条正文）──┘
                                        └──HTTP send_group_msg / send_private_msg──▶ NapCat ──▶ QQ
```

**入口**

```bash
node adapters/qq/index.mjs --dry                          # 只打印收发的一段文本，不连账号
node adapters/qq/index.mjs --dry --text "在吗"            # 换一句模拟收到的
node adapters/qq/index.mjs --napcat http://127.0.0.1:3000 \
     --group 123456 --text "晚上好" --live                # 真发一条（需要一个活着的 NapCat）
```

**消息怎么变成 House 的一条 text**

OneBot 的 `message` 可能是字符串，也可能是段数组（`[{type:'text'},{type:'at'},{type:'image'}]`）。适配器只做一件事：把段数组拍平成纯文本——`text` 段原样拼、`at` 拼成 `@名字`、其它段拼成 `[图片]` / `[表情]` 这类占位。拍平之后就是 `deliver` 要的那种「一条 text」，内核不需要认识 OneBot 的任何结构。

**幂等**：同一个 `message_id` 在 10 分钟内只处理一次（进程内小表）。NapCat 断线重连会重发上报，不做这一步就是两条记忆。

**为什么闸不在适配器里**

- 出口只有一个：`core/deliver.mjs`。适配器只发内核给它的文本，不自己判、不自己重试。
- 适配器里再挂一道，就会出现两份判断逻辑；哪天两边的规则不同，谁都不知道该信哪份。
- 闸要拦的是「所有通道往外说的话」，不是「某个通道」；放在通道里，新接的通道就自动漏一道。

**失败怎么表现**：内核没起来 / 内核退出码非 0 / NapCat 拒收——都往 stderr 说清楚、退出码非 0，不悄悄吞。想先看效果就加 `--dry`，它不连账号、不跑模型。

## 出口闸（可选，进程外）

小屋不自己长规则，只按**退出码**调用一个可移植的 CLI：`0` 放行 / `3` 拦下 / `2` 参数或配置错。
闸没跑起来（崩溃、超时、找不到）一律按拦下处理（fail-closed）。

`house.json` 里配：

```json
"guard": {
  "command": "node",
  "args": ["vendor/outbound-guard/bin/check.mjs"],
  "config": "guard.json",
  "mode": "enforce"
}
```

- 相对路径按**屋目录**解析，别人把屋搬到哪都能跑。
- `core/guard.mjs` 是唯一调用点；`core/deliver.mjs` 在往外发之前调它，通道代码不碰闸。
- 换闸只改 `house.json`；换版本只替换 `vendor/` 下那个目录。
