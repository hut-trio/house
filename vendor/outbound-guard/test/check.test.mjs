import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide, loadConfig, DEFAULT_CONFIG } from '../bin/check.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'og-cli-'));
const wl = path.join(dir, 'owner.json');
fs.writeFileSync(wl, JSON.stringify({ dm: ['owner'], group: [] }), 'utf8');

const cfgFile = path.join(dir, 'guard.json');
fs.writeFileSync(cfgFile, JSON.stringify({
  channels: { chat: { channel: 'group', profile: 'internal' }, pm: { channel: 'dm', profile: 'strict' } },
  ownerWhitelist: wl,
  extraRules: [{ id: 'X-CODE', pattern: '\\bsecret\\b', why: '不许贴密钥' }]
}), 'utf8');

test('没给 --channel：exit 2', () => {
  const r = decide(['--text', 'hi']);
  assert.equal(r.code, 2);
  assert.equal(r.out.rule, 'H0-NO-CHANNEL');
});

test('默认配置：群里发图拦 3，普通文本放 0', () => {
  assert.equal(decide(['--channel', 'group', '--kind', 'image', '--text', '']).code, 3);
  assert.equal(decide(['--channel', 'group', '--kind', 'text', '--text', '收到']).code, 0);
});

test('配置里的渠道别名生效：chat -> group/internal，路径放行', () => {
  const r = decide(['--config', cfgFile, '--channel', 'chat', '--text', '文件在 D:\\demo\\a.md']);
  assert.equal(r.code, 0, JSON.stringify(r.out));
  assert.equal(r.out.profile, 'internal');
});

test('配置里的渠道别名 + 白名单：主人私聊贴贴放行，陌生人拦', () => {
  assert.equal(decide(['--config', cfgFile, '--channel', 'pm', '--text', '贴贴', '--target', 'owner']).code, 0);
  assert.equal(decide(['--config', cfgFile, '--channel', 'pm', '--text', '贴贴', '--target', 'stranger']).code, 3);
});

test('额外禁词：enforce 拦 3，dry 记 wouldBlock 但放 0', () => {
  const e = decide(['--config', cfgFile, '--channel', 'chat', '--text', 'this is secret']);
  assert.equal(e.code, 3);
  assert.equal(e.out.rule, 'X-CODE');
  const d = decide(['--config', cfgFile, '--channel', 'chat', '--text', 'this is secret', '--mode', 'dry']);
  assert.equal(d.code, 0);
  assert.equal(d.out.wouldBlock, true);
});

test('配置读不了：exit 2，不静默', () => {
  const r = decide(['--config', path.join(dir, 'nope.json'), '--channel', 'group', '--text', 'x']);
  assert.equal(r.code, 2);
  assert.equal(r.out.rule, 'G0-BAD-CONFIG');
});

test('额外禁词正则写错：exit 2，不静默', () => {
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ extraRules: [{ id: 'X-BAD', pattern: '([' }] }), 'utf8');
  const r = decide(['--config', bad, '--channel', 'group', '--text', 'x']);
  assert.equal(r.code, 2);
  assert.equal(r.out.rule, 'G1-BAD-RULE');
});

test('白名单文件不存在：按「不是主人」处理（更严，不更松）', () => {
  const noWl = path.join(dir, 'no-wl.json');
  fs.writeFileSync(noWl, JSON.stringify({ channels: { pm: { channel: 'dm', profile: 'strict' } }, ownerWhitelist: path.join(dir, 'missing.json') }), 'utf8');
  const r = decide(['--config', noWl, '--channel', 'pm', '--text', '贴贴', '--target', 'owner']);
  assert.equal(r.code, 3);
  assert.equal(r.out.rule, 'H3-INTIMATE-SCOPE');
});

test('loadConfig 不传文件时等于默认配置，且不被上次调用污染', () => {
  const a = loadConfig();
  assert.deepEqual(a.channels, DEFAULT_CONFIG.channels);
  a.channels.group.profile = 'strict';
  const b = loadConfig();
  assert.equal(b.channels.group.profile, 'internal');
});

test('dry 模式对正常消息也是 0 且 wouldBlock=false', () => {
  const r = decide(['--channel', 'group', '--text', '好的', '--mode', 'dry']);
  assert.equal(r.code, 0);
  assert.equal(r.out.wouldBlock, false);
});

test('--stdin：正文从标准输入来，命中额外禁词照样 exit 3', () => {
  const r = decide(['--config', cfgFile, '--channel', 'chat', '--stdin'], '这是一段很长的卡片文案，里面有 secret 这个词');
  assert.equal(r.code, 3);
  assert.equal(r.out.rule, 'X-CODE');
});

test('--stdin 优先于 --text，长文本不受命令行长度限制', () => {
  const long = '正常文案' + '字'.repeat(5000);
  const r = decide(['--config', cfgFile, '--channel', 'chat', '--stdin', '--text', 'ignored'], long);
  assert.equal(r.code, 0);
  assert.equal(r.out.ok, true);
});
