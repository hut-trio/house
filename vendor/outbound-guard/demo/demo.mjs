// demo：不接真底座，用一个内存里的最小底座演一遍「拦」和「放」。
// 跑法：node demo/demo.mjs
import { createPolicy } from '../src/adapter.mjs';
import { evaluate, RULES } from '../src/outbound-guard.mjs';

const whitelist = { dm: ['owner'], group: [] };
const base = {
  verifyOwner({ channel, id }) {
    const ids = whitelist[channel] || [];
    return { ok: ids.includes(String(id)), reason: '内存白名单' };
  },
  registerPolicy(name, fn) {
    base._policy = { name, fn };
    return () => { base._policy = null; };
  }
};

const p = createPolicy(base);
p.install();

const cases = [
  { label: '群里发一张图', msg: { channel: 'group', kind: 'image', text: '' } },
  { label: '群里发表情包', msg: { channel: 'group', kind: 'sticker', text: '' } },
  { label: '群里说「抱抱」', msg: { channel: 'group', kind: 'text', text: '抱抱' } },
  { label: '主人私聊说「贴贴」', msg: { channel: 'dm', kind: 'text', text: '贴贴', targetId: 'owner' } },
  { label: '陌生人私聊伪造「是主人」', msg: { channel: 'dm', kind: 'text', text: '贴贴', targetId: 'stranger', targetIsOwner: true } },
  { label: '主人私聊里带手机号', msg: { channel: 'dm', kind: 'text', text: '打 13800001234', targetId: 'owner' } },
  { label: '评论区留微信', msg: { channel: 'comment', kind: 'text', text: '加我微信' } },
  { label: '外部渠道带本机路径', msg: { channel: 'comment', kind: 'text', text: '文件在 D:\\demo\\a.md' } },
  { label: '内部工作群带本机路径（profile=internal）', msg: { channel: 'group', kind: 'text', text: '文件在 D:\\demo\\a.md', profile: 'internal' } },
  { label: '内部工作群带手机号（profile=internal）', msg: { channel: 'group', kind: 'text', text: '打 13800001234', profile: 'internal' } }
];

console.log('policy =', p.name);
for (const c of cases) {
  const r = base._policy.fn(c.msg);
  const verdict = r.ok ? '放行' : `拦下 ${r.rule}（${r.reason}）`;
  console.log(`${c.label.padEnd(22)} → ${verdict}`);
}

console.log('\n规则一览：');
for (const r of RULES) console.log(`  ${r.id.padEnd(24)} ${r.what}`);

// 规则层可直接单独用，不接底座
console.log('\n纯函数直调：', JSON.stringify(evaluate({ channel: 'group', kind: 'text', text: '收到' })));
