# 这里是放「别人写的小零件」的地方

## vendor/outbound-guard/ （出口闸，v0.1.4）

- 同步自 [`hut-trio/outbound-guard`](https://github.com/hut-trio/outbound-guard) **v0.1.4**（MIT）。
- 状态：**原样放进来，一个字节不改**；升级就整目录替换并更新这一行。
- 它自己的测试：规则 30 / 接线 11 / 命令行 12 全过（`node --test test/outbound-guard.test.mjs test/adapter.test.mjs test/check.test.mjs`）。
- 0.1.4 相比 0.1.3：覆盖分隔写法的手机号、Windows 正斜杠路径、Unix 家目录路径与 IPv6 地址；策略名统一为 `outbound.guard`；内部工作群档位只放宽本机路径，手机号和 PII 仍拦。

为什么放 vendor 而不是 `src/`：这是独立版本、独立许可证的第三方件（见 `vendor/outbound-guard/LICENSE`）。
小屋内核只按**退出码**跟它对话（0 放行 / 3 拦下 / 2 配置错），不 import 它的内部函数——这样换版本、换实现都不用动内核。

接法（`house.json`，可选）：

```json
"guard": {
  "command": "node",
  "args": ["vendor/outbound-guard/bin/check.mjs"],
  "config": "guard.json",
  "mode": "enforce"
}
```

`core/guard.mjs` 负责调用；`core/deliver.mjs` 在往外发之前调它，`exit 3` 一律拦下，闸本身出错也拦（fail-closed）。
