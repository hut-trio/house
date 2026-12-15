# 三分钟装好一间小屋（验收照这个走）

前提：Node.js ≥ 20（`node -v` 有版本号即可）。不需要数据库、账号、域名、密钥。

## 1. 造屋

```bash
cd house
node core/boot.mjs init --dir ./myhouse --name 我的小屋
```

预期：打印 `✓ 屋造好了：…`，并列出 `house.json`、`data/memory`、两只示例 agent（小风/kite、小露/luna）、`新建文件 15 个`。

## 2. 不联网先跑通（mock 档）

编辑 `myhouse/house.json`，把 `model` 整段换成：

```json
"model": {
  "default": "mock",
  "providers": { "mock": { "type": "mock" } }
}
```

然后：

```bash
node core/boot.mjs say --dir ./myhouse --agent kite --text "今天有点乱，先做什么"
```

预期：`→ 小风（mock · mock）`，下一行 `（mock 档，没连真模型）收到：…`，末尾 `已记进 journal`。
看一眼 `myhouse/data/memory/agents/kite/journal.md`，应有这次对话一行。

## 3. 体检

```bash
node core/boot.mjs doctor --dir ./myhouse
```

预期：逐项 `✓`，最后 `全部通过`，退出码 0。

## 4. 手机/浏览器入口（可选）

```bash
node core/boot.mjs serve --dir ./myhouse
```

预期：`✓ 小风 的网页入口：http://127.0.0.1:5190/`（端口取自 `house.house.port`）。
打开后能看到 agent 表、各自人设、底部输入框；这一页读的就是 `myhouse/data/memory`，没有第二份数据。

## 5. 出口闸（可选，进程外）

先把闸搬进屋里（屋要能整个带走，不依赖仓库位置）：

```bash
cp -r vendor/outbound-guard ./myhouse/vendor/
```

`house.json` 加：

```json
"guard": {
  "command": "node",
  "args": ["vendor/outbound-guard/bin/check.mjs"],
  "config": "guard.json"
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

再跑第 2 步那句 `say`，换成正本里含 `api_key: x` 的文本：预期打印 `✗ 被出口闸拦下：X-NO-SECRET · 不许贴密钥`。

## 6. 测试

```bash
node --test test/smoke.test.mjs
```

预期：6 条全 `✔`。

## 卡住时

- `init` 说目录已有 `house.json`：这是正常的（不覆盖）。换 `--dir` 或先移走旧的。
- `say` 报连不上模型：说明还在用 `local` 档（默认指向 `127.0.0.1:8095`）。照第 2 步切 mock，或改 `model.providers` 指到你的模型。`doctor` 会直接标出来：本机连不上是 `⚠`（警告），云端地址缺 `apiKey` 是 `✗`。
- 网页打不开：确认 `serve` 还在前台；端口被占就改 `house.house.port`。


