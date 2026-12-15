# QQ 通道适配器（示例）

NapCat（OneBot v11）↔ 小屋内核。一个可执行文件，零依赖，Node ≥20。

## 试一下（不连账号）

```bash
node adapters/qq/index.mjs --dry
```

会打出四行：收到的文本、交给内核的命令、内核回的文本、发回的文本——但一条也不会真发出去。

## 真发一条

```bash
node adapters/qq/index.mjs --napcat http://127.0.0.1:3000 --group 123456 --text "晚上好" --live
node adapters/qq/index.mjs --napcat http://127.0.0.1:3000 --private 1000000001 --text "晚上好" --live
```

需要一个活着的 NapCat，且 HTTP 端口对上（默认 3000）。

## 它怎么工作

```
收到 QQ 文本 → 拍平成一条纯文本 → spawn `core/boot.mjs say` → 读回一条正文 → HTTP 发回 QQ
```

- **不 import core/**：内核当黑盒用，起进程、喂文本、读 stdout。
- **出口闸不在这里**：唯一出口是 `core/deliver.mjs`，适配器只发内核给它的文本。
- **幂等**：同一个 `message_id` 十分钟内只处理一次（进程内）。
- **不吞错**：内核没起、内核退出码非 0、NapCat 拒收，都往 stderr 写清楚并返回非 0。

## 局限（这一版是示例，不是产品）

- 没有内置 OneBot 服务器，也不做 HTTP 上报监听；真实接入时用 NapCat 的 `http` 上报指向一个小壳，把 `message` 拍平后调这里的 `inbound()`。
- 只搬文本；图片、语音、合并转发一律拍成占位。
- 私聊 / 群聊两个动作，别的 action（撤回、表情回应）没做。
