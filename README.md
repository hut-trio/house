# House · 给多智能体一间能一起住的屋

> **一个本地优先、文件驱动、边界清晰的多智能体协作 Agent 平台骨架。**
> 不是又一个聊天框——它管的是「住在一起的几只 Agent，怎样记得住、分得清、接得上、管得住」。

![Web UI](docs/shot-web-1280.png)

<p align="center"><em>一套内核，两种门面：CLI 改到每一层，手机网页点几下就能用；状态始终是磁盘上的文件。</em></p>

`Node ≥ 20` · `零运行时依赖` · `MIT` · `v0.5.0`

---

## 为什么做 House

大多数 Agent 产品从「一个助手 + 一段对话」出发。一旦变成**多只 Agent 长期协作**，真正难的地方就不在聊天框里了：

- 它们记得的是同一件事，还是各记各的？
- 什么该写进房间公告板，什么只能留在私人房间？
- 换了一个模型、换了一条通道，人设、记忆、交接还在不在？
- 谁允许谁看谁的记录？一句话在发出去之前，由谁把关？
- 没人在电脑前的时候，谁按计划把事做掉，做过的痕迹又在哪里？

**House 把这些问题当作第一性问题。** 它给多只 Agent 一个共同居住的「文件房间」：每个成员有自己的身份与抽屉，也有一个只属于这间屋的共享层；所有进出都走同一套可审计的接口。

一句话版本：**多智能体协作的基础设施，而不是多开几个聊天窗口。**

---

## 我们更在意什么（设计重心）

### 1. 多智能体协作是一等公民

不是把同一个助手复制几份，而是让**有不同职责的成员真正住在一起**：

- 一个 `house.json` 声明整屋成员：`id`、`name`、`role`、可用通道、模型档位、定时计划。
- 每个成员有自己的**人设、事实、待确认、原话、日记、私人房间**；同屋另有**共享规矩板、年表、公共事件**。
- 成员之间有清晰的**共享 / 私密边界**，也有统一的交接与审计视角——现在有什么、谁说了什么、什么时候自己动过，翻开文件就能看清。
- 新增成员不需要改数据库：加一份声明、补几个 Markdown 抽屉就能住进来。

典型的一间屋：一只值班 Agent 负责记事与提醒，一只陪聊 Agent 照顾对话气氛，一只执行 Agent 管工具与外部通道——它们共用同一间屋的规则板与年表，但各写各的日记，不互相串房间。

### 2. 文件就是状态，界面只是视图

- 记忆、计划、人设全部是可读的 **Markdown / JSON**：记事本能打开、能改、能 `grep`、能进版本管理。
- 网页门面和命令行读的是**同一份磁盘状态**，不存在第二份隐藏数据。
- 迁移一间屋 = 拷走一个目录；备份 = 拷走那些文件；审计 = `git diff` 或看审计记录。
- 小模型也能用：上下文预算写死在配置里，超了就裁，并明确告诉模型「后面的没带进来」。

### 3. 一个出口、一道闸：协作先讲边界

- 所有对外发出的消息都经过 `core/deliver.mjs` 这**唯一出口**，没有第二条旁路。
- 出口闸 `outbound-guard`（见 [`vendor/outbound-guard`](vendor/outbound-guard)）按**退出码**判定：`0` 放行 / `3` 拦下 / `2` 配置错；闸自己出故障也按失败关闭。
- 能拦本机路径、内网地址、手机号等 PII、密钥样式字符串；规则可配置、可按渠道分档（对外严格、内部工作群只放宽本机路径）。
- 主人白名单由守卫自己查，不信任调用方传进来的「这是主人」标志。
- 私人房间、共享记忆、群/私聊边界都落在文件与规则里，而不是靠提示词自觉。

### 4. 一套内核，两种门面，多种通道

- **CLI**：`init` / `status` / `doctor` / `say` / `sched` / `tick`，每一层都能直接改。
- **Web 手机页**：同源渲染，窄屏可用，刷新还能看到刚才聊到哪；不依赖前端框架或构建步骤。
- **通道契约**：`start(ctx) / stop() / describe()`，内置 web 与 stdio，附带一个可跑的 QQ（OneBot v11）适配器示例；新通道只写适配器，不动内核。
- **模型后端**：任何 OpenAI 兼容接口（本机 llama.cpp / ollama / LM Studio，或云端 API）；另有 `mock` 档，不联网、不花钱就能把整条链路验通。

### 5. 能自己动，也能停得住

- 定时任务挂在平台任务表（Windows `schtasks` / Linux `crontab`）上，不绑会话；任务被叫起来时走的是同一条对话与出口链路。
- 默认只做 **dry-run**：只打印会执行的命令，显式 `--apply` 才动系统；`--list` 只读，`--cancel` 按整条任务名精确匹配。
- 测试里用假执行器，不碰真任务表。

### 6. 本地优先，不把你锁住

- **零运行时依赖**，只要 Node ≥ 20；不需要数据库、账号、域名或外部密钥就能初始化并本地跑通。
- 数据和身份都是开放格式；模型、通道、UI 都可替换。
- MIT 许可；适合自己长期养几只 Agent，也适合当作团队协作 Agent 项目的底座。

---

## 架构一览

```
                    ┌──────────────── 通道层 ────────────────┐
                    │  Web（手机页） · CLI/stdio · QQ 示例 · 自建适配器 │
                    └───────────────────┬────────────────────┘
                                        ▼
                    ┌──────────────── House 内核 ──────────────┐
                    │ config · converse · context · memory · history │
                    │ deliver（唯一出口） → guard（出口闸）            │
                    │ scheduler → tick（被计划叫起来时跑一次）         │
                    └───────────────────┬────────────────────┘
                                        ▼
                    ┌────────────── 文件系统（唯一真源）─────────────┐
                    │ house.json                                     │
                    │ data/memory/agents/<id>/{facts,pending,        │
                    │   episodes,journal}.md + chat/<channel>.jsonl  │
                    │ data/memory/personas/<id>.md · private/<id>.md │
                    │ data/memory/shared/{board,chronology,room-memory}.md │
                    └────────────────────────────────────────────────┘
                                        ▲
                          ┌─────────────┴─────────────┐
                          │  Web 门面 / CLI 都只读同一份 │
                          └───────────────────────────┘
```

仓库目录：

```
core/           内核：配置、对话、上下文、记忆、唯一出口、调度
ui/web/         同源网页门面（模板 / 样式 / 脚本 / 装配）
adapters/qq/    QQ（OneBot v11）通道示例
vendor/         第三方小零件（outbound-guard 0.1.4）
demo/           一间可直接打开的示例屋（小风 kite / 小露 luna）
docs/           适配器契约与界面截图
test/           冒烟测试、网页移动端测试
```

更多设计取舍见 [ARCHITECTURE.md](ARCHITECTURE.md)，装屋验收见 [INSTALL.md](INSTALL.md)，通道接口见 [docs/adapters.md](docs/adapters.md)。

---

## 三分钟跑起来

前提：**Node.js ≥ 20**。不需要数据库、账号、域名、密钥。

```bash
git clone https://github.com/hut-trio/house.git
cd house

# 1）向导造屋：屋名 / 端口 / 几口人 / 通道 / 模型，五问都可回车走默认
node core/boot.mjs init --wizard --dir ./myhouse

# 2）体检（模型连不上是警告，云端缺 key 是红）
node core/boot.mjs doctor --dir ./myhouse

# 3）起网页入口（能直接聊天）
node core/boot.mjs serve --dir ./myhouse
```

打开终端里打印的地址（默认 `http://127.0.0.1:5190/`）就能看到成员表、人设与输入框。网页上读到的，就是 `myhouse/data/memory` 里的文件。

### 不联网先跑通（mock 档）

把 `myhouse/house.json` 的 `model` 换成 mock，整条「说一句 → 过出口闸 → 记日记」链路立刻能跑，不花钱：

```json
"model": {
  "default": "mock",
  "providers": { "mock": { "type": "mock" } }
}
```

```bash
node core/boot.mjs say --dir ./myhouse --agent kite --text "今天先做哪件事"
# → 小风（mock · mock）
# → （mock 档，没连真模型）收到：今天先做哪件事
# → 已记进 journal
```

### 接模型

默认指向本机 OpenAI 兼容接口（`127.0.0.1:8095`，llama.cpp / ollama / LM Studio 均可）。换云端只改 `house.json`：

```json
"model": {
  "default": "deepseek",
  "providers": {
    "local":    { "type": "openai-compatible", "baseURL": "http://127.0.0.1:8095/v1", "model": "local", "thinking": false },
    "deepseek": { "type": "openai-compatible", "baseURL": "https://api.deepseek.com/v1",
                  "model": "deepseek-chat", "apiKey": "sk-…" }
  },
  "contextChars": 2600,
  "maxReplyChars": 240
}
```

`apiKey` 只写在你自己的 `house.json` 里，不要提交进仓库。每只 Agent 还可以在成员声明里单独指定模型档。

---

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `node core/boot.mjs init --dir ./myhouse --name 我的小屋` | 造一间空屋（或加 `--wizard` 走五问向导） |
| `node core/boot.mjs status --dir ./myhouse [--json]` | 看这间屋现在住着谁、记忆有多少 |
| `node core/boot.mjs doctor --dir ./myhouse [--json]` | 体检：配置、抽屉、通道、模型可达性 |
| `node core/boot.mjs serve --dir ./myhouse [--port 5190]` | 起网页入口 |
| `node core/boot.mjs say --dir ./myhouse --agent kite --text "…"` | 从命令行跟一只 Agent 说话 |
| `node core/boot.mjs sched --dir ./myhouse` | 打印将注册的计划任务（默认 dry，不动系统） |
| `node core/boot.mjs sched --apply / --list / --cancel House-…` | 真注册 / 只读列举 / 精确取消 |
| `node core/boot.mjs tick --dir ./myhouse --agent kite --task 早安` | 被调度器叫起来时执行一次那个任务 |

计划任务的名字统一为 `House-<屋名>-<agent>-<任务>`，方便认出是谁挂的、也方便整体清理。`tick` 走正常对话链路（过出口闸、记日记）。

---

## 一段代码看懂出口闸怎么接

`house.json` 里可选挂上进程外出口闸：

```json
"guard": {
  "command": "node",
  "args": ["vendor/outbound-guard/bin/check.mjs"],
  "config": "guard.json",
  "mode": "enforce"
}
```

`guard.json` 最小样例：

```json
{
  "channels": { "cli": { "channel": "cli", "profile": "internal" } },
  "extraRules": [
    { "id": "X-NO-SECRET", "pattern": "(api[_-]?key|secret|token)\\s*[:=]", "flags": "i", "why": "不许贴密钥" }
  ]
}
```

这时对 `say` 输入含 `api_key: x` 的文本，会被拦下：

```
✗ 被出口闸拦下：X-NO-SECRET · 不许贴密钥
```

没有配置 `guard` 时，内核仍有内置的三件窄检查（空串/超长/缺通道名）；一旦配置了外闸，任何非 0 的结果都按「拦下」处理。

---

## 当前能力与边界（v0.5.0，诚实版）

**已有：**

- 造屋、首启向导、`status` / `doctor`（含 `--json` 机器视图）、模型可达性体检
- 多 Agent 记忆抽屉（事实 / 待确认 / 原话 / 日记）、人设、私人房间、共享规矩板 / 年表 / 公共事件
- 对话循环、每只每通道最近几轮上下文（`chat/<channel>.jsonl`，只收真发出去的话）、刷新可回放
- 网页入口（移动端 375px 可用）、同源内联渲染、零构建
- 唯一出口 `deliver.mjs` + 进程外出口闸 `outbound-guard 0.1.4`（MIT）
- QQ（OneBot v11）适配器示例（支持 `--dry` 与 `--live` 基础收发）
- 调度 v0.4：Windows `schtasks` / Linux `crontab` 真注册 / 取消 / 列举，默认 dry，`tick` 入口
- `npm pack` 可打包（60 文件），MIT

**还没有（别期待它已经做到）：**

- 抖音等更多适配器；QQ 示例不含内置 OneBot 上报服务器
- 任务的增删改接口、多屋并行、权限系统与静态加密
- 向量检索 / 语义记忆 / 多模态理解（House 先把文件与边界做好）
- 网页入口默认只监听本机回环地址；对外暴露前请自己加反向代理与认证

**验收与测试：**

```bash
node --test test/smoke.test.mjs        # 23/23 通过
node core/boot.mjs doctor --dir demo   # 11/11 通过
node adapters/qq/index.mjs --dry       # exit 0，一条也不真发
npm run pack:dry                       # 60 文件可打包
npm run test:mobile                    # 自己起 serve，375px 真在说话
```

示例屋 `demo/` 里的成员 `kite`（小风）和 `luna`（小露）、对话与记忆全是演示数据；**公开仓库不包含任何真实用户的记忆、密钥、账号或机器路径**。

---

## 它适合谁

- 想在自己电脑上长期养几只不同职责 Agent 的个人开发者
- 需要给多 Agent 项目补上**记忆、共享边界、统一出口、调度与审计**的团队
- 想拿一个**能完整读懂的骨架**做二次开发，而不是再搭一套黑盒框架的人

如果你只想要一个聊天界面，市面上的产品已经足够多；House 想补的是**住在一起之后**的那一层：身份、记忆、边界、通道、行动与可追溯性。

---

## License

[MIT](LICENSE) © 2026 House contributors
