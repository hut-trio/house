# outbound-guard · 出口硬约束

**一句话**：一条消息在发出去之前，先过一遍「能不能发、发给谁、带没带不该带的东西」。

规则层是**纯函数**（不读文件、不写文件、不联网），「对面是不是主人」这类身份判断交给公共底座 `shared-guard`，本插件不自己存身份、不自己审计。
规则留在本插件里，公共底座一行不改。

- 版本：0.1.4
- 许可证：MIT
- 运行环境：Node.js ≥ 18（ESM）
- 依赖：零（对接公共底座时可选）

---

## 1. 它管什么

| 代号 | 规则 | 效果 |
|---|---|---|
| `H0-NO-CHANNEL` | 没给渠道 | 拦（判不了场景就不发） |
| `H1-GROUP-ONLY-STICKER` | 群里只允许文本和表情包 | 群里发图片/文件/语音 → 拦，提示走私聊 |
| `PII-PATH` | 本机路径不外发 | `盘符:\...`、`盘符:/...`、`\\主机\...`、`/home/...` 等 Unix 常见根路径、`~/...` → 拦 |
| `PII-PHONE` | 手机号不外发 | 11 位手机号、带 `-`/空格/`.` 分隔、`+86` 前缀 → 拦（**主人私聊也拦**） |
| `PII-QQ` | QQ 号不外发 | `数字 + Q/QQ` 或 `QQ/Q号 + 数字` → 拦 |
| `PII-LAN` | 内网地址不外发 | `10.x` / `192.168.x` / `172.16–31.x` → 拦 |
| `PII-IPV6` | IPv6 地址不外发 | 结构校验过的 IPv6 地址（含 `::` 写法）→ 拦；`12:30:45` 这类时间不误判 |
| `H3-INTIMATE-SCOPE` | 亲昵只对主人的一对一私聊 | 群、评论区、陌生人私聊里的亲昵词 → 拦 |
| `H4-NO-SOLICIT` | 不导流、不留联系方式 | 加微信、扫码、二维码、私聊我 → 拦 |

它**不管**的：这句话得不得体、会不会伤人、语气像不像人设。那类判断机器一秒判不了，不进代码。

### 1.1 渠道档位（0.1.1 加）

同理一条消息，对外发和内部发，要求不一样。所以 `evaluate` 多一个 `profile`：

| 档位 | 用途 | 本机路径 | 手机号 / 内网 / QQ | 群聊图片 | 亲昵词 |
|---|---|---|---|---|---|
| `strict`（默认） | 评论区、陌生人私聊、外部发布 | 拦 | 拦 | 拦 | 只放主人私聊 |
| `internal` | 自家工作群、内部协作 | **放行** | 拦 | 拦 | 只放主人私聊 |

**`internal` 只放宽「本机路径」一条**——内部群报文件位置是交活刚需，不是事故。其它一条不改，别把 `internal` 当「全放行」用。

档位传错（拼错、写个 `all`）一律退回 `strict`，不因参数写错而放宽。

---

## 2. 它不管什么

- 不判断内容是否得体、是否伤人（判断类不进代码）；
- 不负责「谁是谁」的身份认定——那是公共底座 `shared-guard` 的 `verifyOwner`；
- 不自己写审计——底座会记（放行一行、拦下一行）；
- 不自动接管发送管道：**调用方要显式 `install()`**，没装就不会生效。

---

## 3. 两种用法

### 3.1 只想要规则（不接底座）

```js
import { evaluate, checkOutbound } from './src/outbound-guard.mjs';

evaluate({ channel: 'group', kind: 'image', text: '' });
// { ok:false, rule:'H1-GROUP-ONLY-STICKER', reason:'群聊只允许表情包；图片/文件请走私聊', code:3 }

evaluate({ channel: 'group', kind: 'text', text: '收到，我去做' });
// { ok:true, rule:null, reason:null }
```

`checkOutbound(msg)` 是兼容旧代码的薄包装：它把 `msg.targetIsOwner === true` 当作 `owner`。
**真实发送场景不要用它**，用下面的接线方式——否则调用方自己说「我是主人」就绕过去了。

### 3.2 接公共底座（推荐）

```js
import { install } from './src/adapter.mjs';

await install({ basePath: '/path/to/shared-guard.mjs' });
// 或者不传 basePath，改设环境变量 SHARED_GUARD_PATH
```

装好之后，底座每次 `enforce(msg)` 都会先问一遍本策略：

```js
base.enforce({ from: 'agent', channel: 'group', kind: 'image', text: '' });
// { ok:false, code:3, rule:'H1-GROUP-ONLY-STICKER', reason:'群聊只允许表情包；图片/文件请走私聊' }
```

底座需要提供两口：

| 接口 | 签名 | 用途 |
|---|---|---|
| `registerPolicy` | `(name, fn) => uninstall()` | 注册策略；返回的 `uninstall()` 可撤销 |
| `verifyOwner` | `({ channel, id }) => { ok, reason }` | 判「对面是不是主人」——**只认白名单，不认调用方的说法** |

### 3.3 命令行（0.1.2 加，给非 JS 调用方）

别人不一定用 Node 写发送脚本，所以给一个进程外的入口，任何语言都能调：

```bash
node bin/check.mjs --config guard.json --channel group --kind text --text "收到，我去做"
# {"ok":true,"rule":null,"reason":null,"profile":"internal"}   exit=0
```

| 退出码 | 含义 |
|---|---|
| `0` | 放行 |
| `3` | 拦下（`rule` 里是规则代号，`reason` 是人话） |
| `2` | 参数错或配置读不了（**不静默放行**） |

**长文本走 stdin**（0.1.3 加）：正文是一整段卡片文案时，`--text` 会碰命令行长度限制，改成

```bash
printf '%s' "$TEXT" | node bin/check.mjs --config guard.json --channel group --stdin
```

`--stdin` 时忽略 `--text`，正文从标准输入读，退出码和输出格式与上面完全一致。

调用方约定：**只看退出码**，0 才发；stdout 一行 JSON 便于记日志。
`--mode dry` 时永远 exit 0，但输出里带 `wouldBlock`，用来试跑看会不会拦。

### 3.4 配置文件

```json
{
  "channels": {
    "group":   { "channel": "group",   "profile": "internal" },
    "pm":      { "channel": "dm",      "profile": "strict" }
  },
  "ownerWhitelist": "./owner.example.json",
  "extraRules": [
    { "id": "X-NO-SECRET", "pattern": "(api[_-]?key|secret)\\s*[:=]", "flags": "i", "why": "不许贴密钥" }
  ]
}
```

- `channels`：**你那边渠道叫什么，映射成什么**。左边是你自己的名字（`pm`、`chat`…），右边是判定用的渠道 + 档位。
- `ownerWhitelist`：`{ "<channel>": ["<id>"] }` 的 JSON；相对路径按配置文件所在目录解析。读不到就当「不是主人」。
- `extraRules`：追加规则，`pattern` 是正则字符串，`flags` 可选；命中即拦，`id` 就是返回的规则代号。
- 正则写错、配置读不了 → **exit 2**，宁可不发也不猜。

完整示例见 `demo/guard.example.json` 与 `demo/owner.example.json`。

---

## 4. 接口一览
| 导出 | 位置 | 说明 |
|---|---|---|
| `evaluate(msg)` | `src/outbound-guard.mjs` | 纯函数判决；`msg = {channel, kind, text, owner, profile}`，`profile` 缺省 `strict` |
| `checkOutbound(msg)` | `src/outbound-guard.mjs` | 兼容包装，读 `targetIsOwner` |
| `PROFILES` | `src/outbound-guard.mjs` | 档位表（`strict` / `internal`），可查当前档位放行什么 |
| `RULES` | `src/outbound-guard.mjs` | 规则代号 + 人话说明的数组，可直接生成文档/校验清单 |
| `GROUP_ALLOWED_KINDS` | `src/outbound-guard.mjs` | 群聊允许的类型集合（`text` / `sticker`） |
| `POLICY_NAME` | `src/adapter.mjs` | 注册进底座的策略名，默认 `outbound.guard`（可改本文件一处） |
| `createPolicy(base)` | `src/adapter.mjs` | 用已加载的底座造策略，返回 `{name, check, install, uninstall}`；测试时注入假底座 |
| `loadBase(basePath?)` | `src/adapter.mjs` | 按路径加载底座；缺省读 `SHARED_GUARD_PATH` |
| `install({basePath, base})` | `src/adapter.mjs` | 加载 → 造策略 → 注册，一步到位 |

### 返回值

| 情况 | 返回 |
|---|---|
| 放行 | `{ ok: true, rule: null, reason: null }` |
| 拦下 | `{ ok: false, rule: '<代号>', reason: '<人话>', code: 3 }` |

`code` 统一 `3`，与底座的「被规则拦了」对齐，调用方不用猜。

---

## 5. 配置

| 环境变量 | 缺省 | 说明 |
|---|---|---|
| `SHARED_GUARD_PATH` | 无 | 公共底座模块路径；不设且不传 `basePath` 时 `install()` 直接报错，不静默失效 |
| （底座自己的）主人白名单 | 底座决定 | `verifyOwner` 读的那份；本插件不碰 |

没有配置文件、没有隐藏状态。

---

## 6. 自测

```bash
node test/outbound-guard.test.mjs   # 规则层 30 条
node test/adapter.test.mjs          # 接线层 11 条（用临时目录里的假底座，不碰本机真实路径）
node test/check.test.mjs            # 命令行 12 条
```

三条命令都应全过、`exit=0`。

> 本机坑：`node --test` 会因测试运行器要开子进程管道而被拒（`spawn EPERM`）。
> **直接跑测试文件**即可，别用 `node --test`，也别把 node 的输出接 `| Select-Object` 之类的管道。

演示：

```bash
node demo/demo.mjs
```

打印七条样例的「拦/放」结论和规则一览，不读写任何真实文件。

---

## 7. 已知边界

1. **PRIVATE 渠道名由底座白名单定**：规则里「私有渠道」= 既不是 `group` 也不是 `comment`。渠道怎么命名（`dm` / `xiao` / …）由接入方决定，只要底座白名单里登记了同名渠道即可。
2. **PII 是正则启发式**：中文数字手机号、拆开写的号码、图片里的号码判不出来。它是「防手滑」的闸，不是合规扫描器。IPv6 用结构校验，`12:30:45` 这类时间不会误判；普通 URL 也不当本机路径拦。
3. **不挂在发送管道上**：装不装由调用方决定；本插件不会偷偷拦截。
4. **`H3` 依赖 `verifyOwner`**：底座读不到白名单时按「不是主人」处理（更严，不更松），不会因此放行。

---

## 8. 脱敏与留档

- 仓库内**没有**真实姓名、真实账号、真实机器路径、真实记忆正文；示例路径（如 `D:\demo\notes.md`）是虚构的。
- 规则来自实际踩过的坑：群里发图被平台拦、路径/号码误发、亲昵词发错场景。
- 归档位置：`library/06-插件/outbound-guard/`（文档库唯一正本目录）；索引行由目录负责人登记。

## 9. 为什么非要有它

见 [docs/WHY.md](docs/WHY.md)：三条真实事故（去身份化后）和「为什么放在代码里，不放在人脑子里」。

## 10. 更新记录

- **0.1.4（2026-12-15）**：补外部试用报出来的绕过——`QQ: 123456` 这类前缀写法、`138-1234-5678`/`138 1234 5678` 这类带分隔的手机号、Windows 正斜杠路径 `C:/...`、Unix 路径 `/home/...`、IPv6 地址；新增 `PII-IPV6` 规则；补了 URL 与时间不误伤的用例。规则层 22 → 30 条。
- 0.1.3：`--stdin` 长文本输入。
- 0.1.2：进程外 CLI `bin/check.mjs`。
