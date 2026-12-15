# 架构

一间屋由五层组成。每一层都有一份契约，任何人都能替换其中一层而不动其他层。

```
        ┌─────────────────────────────────────────┐
        │  门面：网页 / 命令行 / 手机页            │  ← 只是视图
        └───────────────▲─────────────────────────┘
                        │ 读文件（没有第二份数据）
        ┌───────────────┴─────────────────────────┐
        │  层 5  模型：一个 OpenAI 兼容接口        │
        │  层 4  调度：任务挂平台，不挂会话        │
        │  层 3  通道：谁从哪儿说话（插件）        │
        │  层 2  记忆：每只一套抽屉 + 共享 + 私人  │
        │  层 1  内核：house.json + 文件布局       │
        └─────────────────────────────────────────┘
```

一句话进来、一句话出去，走的是固定的一条路：

```
通道 → converse()
        ├─ context.buildMessages()  人设 + 事实 + 原话 → 提示词
        ├─ model.chat()             问模型
        ├─ deliver()                ← 唯一出口闸，所有通道共用
        └─ journal.md               记一行流水（人不看也行，机器不喂回去）
```

## 层 1：内核

`house.json` 是唯一真源。程序不另存状态、不建数据库，所有派生信息每次重新算。

```json
{
  "house":     { "name": "我的小屋", "port": 5190, "timezone": "Asia/Shanghai" },
  "memory":    { "root": "data/memory" },
  "channels":  { "web": { "type": "builtin-web" } },
  "scheduler": { "backend": "auto" },
  "agents": [
    {
      "id": "kite", "name": "小风", "role": "值班",
      "channels": ["web"], "model": "default",
      "schedule": [{ "name": "早安", "when": "07:30", "prompt": "……" }]
    }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `house.name` | 屋名，界面标题用它 |
| `house.port` | 内置网页入口的端口 |
| `memory.root` | 记忆根，相对路径按屋目录解析 |
| `channels.<名>.type` | 通道类型；没有实现就报「缺适配器」，不静默失败 |
| `scheduler.backend` | `auto` / `schtasks` / `cron` / `none` |
| `agents[].channels` | 这只能从哪儿说话；留空则默认挂第一个通道并告警 |
| `agents[].schedule` | 这只要自己动的事；真正注册交给调度后端 |

没写 id 的 agent、重复 id、挂到不存在的通道——`status` 和 `doctor` 都会点名，不猜。

## 层 2：记忆

```
data/memory/
  agents/<id>/{facts,pending,episodes,journal}.md
  personas/<id>.md
  private/<id>.md
  shared/{board,chronology,room-memory}.md
```

- 每个文件都带 frontmatter：`layer / owner / kind / updated`。
- 条目格式：`- 2026-12-07 17:50 · 一句话`，一行一条，因此 `grep` 就是检索。
- 抽屉的种类由配置的 `memory.drawers` 决定，不写死；加一类抽屉不需要改代码。
- 计数按 `- ` 开头行算——状态页上的数字和 `grep -c '^- '` 一定一致。

**为什么不只靠数据库**：陌生人第一次打开就能看懂自己的屋在记什么。改错了能撤回，搬家就是复制一个目录。

## 层 3：通道

通道是插件，契约见 [adapters.md](adapters.md)。内置两个：

- `builtin-web`：网页入口，能聊天，也列出名册与人设；页面在 `ui/web/`。
- `stdio`：命令行 / 脚本入口。

关键约定：**通道之间只走文本边界**（HTTP / stdin / spawn），不 import 别人的内部代码。这样一只 agent 的通道换实现，不会把别人一起拖下水。

网页的样子不写在通道里：模板 `ui/web/page.html`、样式 `ui/web/style.css`、行为 `ui/web/app.js`，装配在 `ui/web/render.mjs`；`channels.mjs` 只调 `renderPage(house, agent)`。换皮、改手机适配都不必碰通道逻辑，也就能被别人整套替换。

## 层 4：调度

定时任务挂在平台任务表（Windows 计划任务 / cron），不依附任何一个会话。会话可以来去，任务照跑。

v0.1 只做「认得出这台上是哪种任务表」＋「把配置里的计划列出来」；注册、取消、回读真实状态留给后端适配器。宁可说"还没做"，也不假装已经挂上了。

## 层 5：模型

只认一个接口形状：`POST {baseURL}/chat/completions`，OpenAI 兼容。本机 llama.cpp、ollama、LM Studio、云端 DeepSeek / OpenAI 都是它，换就是改 `baseURL`。

两个容易踩的坑，已经写进代码：

- **思考模式要关。** Qwen3 这类模型默认先"想"，`max_tokens` 小的时候正文是空的。配置里 `thinking: false` 会给请求带上 `chat_template_kwargs.enable_thinking = false`。
- **上下文真的小。** 本机 Qwen3-4B 默认 4096 token。所以 `contextChars` 默认 2600 字，超了就裁，并在提示词末尾明说"后面的没带进来"——宁可承认少，不假装全记住。

## 取舍记录

| 日期 | 决定 | 为什么 |
| --- | --- | --- |
| 2026-12-07 | 单独做一个通用平台，而不是把现成的小屋开源 | 现成那间绑死了本机路径、账号和私密记忆，端出去既跑不起来也不该端 |
| 2026-12-07 | 文件即状态，不要数据库 | 普通人看得懂，开发者改得动，界面不会变成第二真源 |
| 2026-12-07 | 一套内核两种门面，同源不双轨 | 双轨必然分叉：简单的越来越傻，强大的越来越难装 |
| 2026-12-07 | 通道只走文本边界 | 通道是最容易分叉的一层，必须能独立替换 |
| 2026-12-07 | 任务挂平台，不挂会话 | 会话会换、会断、会被压缩；任务不该跟着死 |
| 2026-12-07 | 出口闸挂在内核 `deliver()`，不挂各通道 | 挂通道就要每接一个通道重挂一次，迟早漏一个 |
| 2026-12-07 | 日记**不喂回**上下文 | 日记是流水，里面有自己刚说的话；喂回去小模型就复读自己。要它"记得"，写进 facts / episodes |
