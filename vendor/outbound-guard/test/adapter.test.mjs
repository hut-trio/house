import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 接线层：用一个临时目录里的「假底座」跑，不依赖本机任何真实路径。
// 假底座只实现本插件用到的两口：registerPolicy / verifyOwner，外加一个最小 enforce。
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'outbound-guard-'));
const basePath = path.join(tmp, 'fake-base.mjs');
const wlPath = path.join(tmp, 'owner-whitelist.json');
fs.writeFileSync(wlPath, JSON.stringify({ dm: ['owner'], xiao: ['owner'], group: [] }), 'utf8');

fs.writeFileSync(basePath, `
const POLICIES = [];
export function registerPolicy(name, fn) {
  POLICIES.push({ name, fn });
  return () => { const i = POLICIES.findIndex((p) => p.name === name); if (i >= 0) POLICIES.splice(i, 1); };
}
export function listPolicies() { return POLICIES.map((p) => p.name); }
const WL = process.env.FAKE_OWNER_WHITELIST;
export function verifyOwner({ channel, id } = {}) {
  if (!channel) return { ok: false, reason: '没给渠道' };
  let tbl; try { tbl = JSON.parse(require_('fs').readFileSync(WL, 'utf8')); } catch { return { ok: false, reason: '读不到白名单' }; }
  const ids = Array.isArray(tbl[channel]) ? tbl[channel].map(String) : null;
  if (!ids) return { ok: false, reason: '该渠道没登记' };
  if (id === undefined || id === null || String(id) === '') return { ok: false, reason: '没给对面 id' };
  return ids.includes(String(id)) ? { ok: true } : { ok: false };
}
function require_(m) { return globalThis.__fakeRequire(m); }
export function enforce(rec = {}) {
  for (const p of POLICIES) {
    let r; try { r = p.fn(rec); } catch (e) { r = { ok: false, rule: p.name, reason: e.message }; }
    if (r && r.ok === false) return { ok: false, code: 3, rule: r.rule, reason: r.reason };
  }
  return { ok: true, code: 0, rule: 'OK' };
}
`, 'utf8');

const { createRequire } = await import('node:module');
globalThis.__fakeRequire = createRequire(import.meta.url);
process.env.FAKE_OWNER_WHITELIST = wlPath;
process.env.SHARED_GUARD_PATH = basePath;

const adapter = await import('../src/adapter.mjs');
const base = await adapter.loadBase();

test('loadBase 能按 SHARED_GUARD_PATH 加载底座', () => {
  assert.equal(typeof base.registerPolicy, 'function');
  assert.equal(typeof base.verifyOwner, 'function');
});

test('install 把策略注册进底座', async () => {
  const p = await adapter.install({ base });
  assert.equal(p.name, 'outbound.guard');
  assert.ok(base.listPolicies().includes('outbound.guard'));
  p.uninstall();
  assert.ok(!base.listPolicies().includes('outbound.guard'));
  p.install(); // 复位，供后面的用例用
});

const run = (msg) => base.enforce(msg);

test('H1：群里发图被底座拦下', () => {
  const r = run({ from: 'agent', text: '看图', channel: 'group', kind: 'image' });
  assert.equal(r.ok, false);
  assert.equal(r.rule, 'H1-GROUP-ONLY-STICKER');
});

test('H1：群里发表情包放行', () => {
  const r = run({ from: 'agent', text: '嗯', channel: 'group', kind: 'sticker' });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('H3：白名单里的主人私聊可以说贴贴', () => {
  const r = run({ from: 'agent', text: '贴贴', channel: 'dm', kind: 'text', targetId: 'owner' });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('H3：伪造 targetIsOwner 也没用，不在白名单就拦', () => {
  const r = run({ from: 'agent', text: '贴贴', channel: 'dm', kind: 'text', targetId: 'stranger', targetIsOwner: true });
  assert.equal(r.rule, 'H3-INTIMATE-SCOPE');
});

test('H2：连主人私聊也不许带手机号', () => {
  const r = run({ from: 'agent', text: '打 13800001234', channel: 'dm', kind: 'text', targetId: 'owner' });
  assert.equal(r.rule, 'PII-PHONE');
});

test('底座 verifyOwner 抛错时按「不是主人」处理，不崩', () => {
  const boom = { registerPolicy: () => () => {}, verifyOwner: () => { throw new Error('读不了'); } };
  const p = adapter.createPolicy(boom);
  const r = p.check({ channel: 'dm', kind: 'text', text: '贴贴', targetId: 'owner' });
  assert.equal(r.ok, false);
  assert.equal(r.rule, 'H3-INTIMATE-SCOPE');
});

test('createPolicy 拒绝不是底座的入参', () => {
  assert.throws(() => adapter.createPolicy({}), /registerPolicy/);
  assert.throws(() => adapter.createPolicy(null), /registerPolicy/);
});

test('没给底座路径时报错清楚，不静默不挂', async () => {
  const saved = process.env.SHARED_GUARD_PATH;
  delete process.env.SHARED_GUARD_PATH;
  delete process.env.SHARED_GUARD;
  await assert.rejects(() => adapter.install({}), /SHARED_GUARD_PATH/);
  process.env.SHARED_GUARD_PATH = saved;
});

test('底座透传 profile：内部工作群带路径放行，对外仍拦', () => {
  const inner = run({ from: 'agent', text: '文件在 D:\\demo\\a.md', channel: 'group', kind: 'text', profile: 'internal' });
  assert.equal(inner.ok, true, JSON.stringify(inner));
  const out = run({ from: 'agent', text: '文件在 D:\\demo\\a.md', channel: 'comment', kind: 'text' });
  assert.equal(out.rule, 'PII-PATH');
});
