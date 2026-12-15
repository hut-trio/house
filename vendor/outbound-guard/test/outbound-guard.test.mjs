import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOutbound, evaluate, RULES, GROUP_ALLOWED_KINDS } from '../src/outbound-guard.mjs';

// 规则层：22 条用例，不碰底座、不碰文件。
const cases = [
  { name: '群聊发图片 → 拦', msg: { channel: 'group', kind: 'image', text: '' }, want: 'H1-GROUP-ONLY-STICKER' },
  { name: '群聊发文件 → 拦', msg: { channel: 'group', kind: 'file', text: '' }, want: 'H1-GROUP-ONLY-STICKER' },
  { name: '群聊发表情包 → 放', msg: { channel: 'group', kind: 'sticker', text: '' }, want: null },
  { name: '群聊纯文本 → 放', msg: { channel: 'group', kind: 'text', text: '收到，我去做' }, want: null },
  { name: '文本带本机路径 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '文件在 D:\\demo\\notes.md' }, want: 'PII-PATH' },
  { name: '文本带手机号 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '打 13800001234' }, want: 'PII-PHONE' },
  { name: '文本带内网地址 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '连 192.168.0.50 看看' }, want: 'PII-LAN' },
  { name: '普通数字不误伤', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '今天第 3 条，2977 条记录' }, want: null },
  { name: '群里说抱抱 → 拦', msg: { channel: 'group', kind: 'text', text: '抱抱' }, want: 'H3-INTIMATE-SCOPE' },
  { name: '陌生人私聊说贴贴 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: false, text: '贴贴' }, want: 'H3-INTIMATE-SCOPE' },
  { name: '主人私聊说贴贴 → 放', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '贴贴' }, want: null },
  { name: 'QQ 号前缀写法 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: 'QQ: 123456' }, want: 'PII-QQ' },
  { name: '手机号带连字符 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '打 138-1234-5678' }, want: 'PII-PHONE' },
  { name: '手机号带空格 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '打 138 1234 5678' }, want: 'PII-PHONE' },
  { name: 'Windows 正斜杠路径 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '在 C:/users/alice/secret.txt' }, want: 'PII-PATH' },
  { name: 'Unix 家目录路径 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '在 /home/alice/.ssh/id_rsa' }, want: 'PII-PATH' },
  { name: 'IPv6 地址 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '地址 2001:db8::1' }, want: 'PII-IPV6' },
  { name: '普通链接不误伤', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '看 https://example.com/home/a' }, want: null },
  { name: '时间不误判成 IPv6', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '12:30:45 开会' }, want: null },
  { name: '留微信号 → 拦', msg: { channel: 'dm', kind: 'text', targetIsOwner: true, text: '加我微信' }, want: 'H4-NO-SOLICIT' },
  { name: '评论区二维码 → 拦', msg: { channel: 'comment', kind: 'text', text: '扫码进群' }, want: 'H4-NO-SOLICIT' },
  { name: '没给 channel → 拦', msg: { kind: 'text', text: '随便' }, want: 'H0-NO-CHANNEL' }
];

for (const c of cases) {
  test(c.name, () => {
    const r = checkOutbound(c.msg);
    assert.equal(r.ok, c.want === null, JSON.stringify(r));
    assert.equal(r.rule, c.want, JSON.stringify(r));
    if (c.want) assert.equal(r.code, 3);
    if (c.want) assert.ok(typeof r.reason === 'string' && r.reason.length > 0, '拦下必须有人话原因');
  });
}

test('evaluate 不接受调用方伪造 owner：owner 只认显式 true', () => {
  assert.equal(evaluate({ channel: 'dm', text: '贴贴', owner: 'true' }).ok, false);
  assert.equal(evaluate({ channel: 'dm', text: '贴贴', owner: 1 }).ok, false);
  assert.equal(evaluate({ channel: 'dm', text: '贴贴', owner: true }).ok, true);
});

test('RULES 每条都有可读说明，且被用例覆盖', () => {
  const used = new Set(cases.filter((c) => c.want).map((c) => c.want));
  for (const r of RULES) {
    assert.ok(r.id && r.what, JSON.stringify(r));
  }
  for (const id of used) assert.ok(RULES.some((r) => r.id === id), '缺说明：' + id);
  assert.ok(GROUP_ALLOWED_KINDS.has('text') && GROUP_ALLOWED_KINDS.has('sticker'));
});

test('空消息不崩：evaluate() 也能给出结论', () => {
  const r = evaluate();
  assert.equal(r.ok, false);
  assert.equal(r.rule, 'H0-NO-CHANNEL');
});

// ── 渠道档位（2026-12-07 加）：internal 只放宽本机路径一条 ──────────────
test('档位 strict（默认）：群里带路径照拦', () => {
  const r = evaluate({ channel: 'group', kind: 'text', text: '文件在 D:\\demo\\a.md' });
  assert.equal(r.rule, 'PII-PATH');
});

test('档位 internal：工作群带路径放行', () => {
  const r = evaluate({ channel: 'group', kind: 'text', text: '文件在 D:\\demo\\a.md', profile: 'internal' });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('档位 internal 只放宽路径：手机号/内网/QQ 照样拦', () => {
  assert.equal(evaluate({ channel: 'group', kind: 'text', text: '打 13800001234', profile: 'internal' }).rule, 'PII-PHONE');
  assert.equal(evaluate({ channel: 'group', kind: 'text', text: '连 192.168.0.50', profile: 'internal' }).rule, 'PII-LAN');
  assert.equal(evaluate({ channel: 'group', kind: 'text', text: '12345678 的 QQ', profile: 'internal' }).rule, 'PII-QQ');
  assert.equal(evaluate({ channel: 'group', kind: 'text', text: '地址 2001:db8::1', profile: 'internal' }).rule, 'PII-IPV6');
});

test('档位 internal 不放宽群聊图片：群里发图照样拦', () => {
  assert.equal(evaluate({ channel: 'group', kind: 'image', text: '', profile: 'internal' }).rule, 'H1-GROUP-ONLY-STICKER');
});

test('未知档位退回 strict，不因拼错而放宽', () => {
  assert.equal(evaluate({ channel: 'group', kind: 'text', text: '文件在 D:\\demo\\a.md', profile: 'internl' }).rule, 'PII-PATH');
  assert.equal(evaluate({ channel: 'group', kind: 'text', text: '文件在 D:\\demo\\a.md', profile: 'all' }).rule, 'PII-PATH');
});
