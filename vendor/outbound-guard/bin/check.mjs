// outbound-guard · 命令行入口（可移植版）
// 目标：别人装得起来、能改到底，不依赖任何本机路径。
//
// 用法：
//   node bin/check.mjs --channel group --kind text --text "..." [--profile internal]
//                       [--config guard.json] [--target <id>] [--mode dry|enforce] [--json]
// 退出码：
//   0 放行 / 3 拦下 / 2 参数错（含配置读不了）
//
// 原则：
//   1. fail-closed —— 规则或配置自己出错，一律按「拦下」退出，不给调用方「闸坏了就照发」的机会。
//   2. 配置全外置 —— 渠道映射、主人白名单、额外禁词都从 --config 指的 JSON 读；不写死任何路径。
import fs from 'node:fs';
import path from 'node:path';
import { evaluate } from '../src/outbound-guard.mjs';

export const DEFAULT_CONFIG = {
  // 渠道名 -> 判定用渠道 + 档位。调用方只知道自己那边的渠道名，映射放配置里。
  channels: {
    group: { channel: 'group', profile: 'internal' },
    dm: { channel: 'dm', profile: 'strict' },
    comment: { channel: 'comment', profile: 'strict' }
  },
  // 主人白名单文件：{ "<channel>": ["<id>", ...] }。没有就一律当「不是主人」（更严，不更松）。
  ownerWhitelist: null,
  // 额外禁词：[{ id, pattern, why, flags? }]，pattern 是正则字符串。
  extraRules: []
};

export function loadConfig(file) {
  const cfg = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  if (!file) return cfg;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  // 相对路径按配置文件所在目录解析，而不是调用方的当前目录——别人从哪儿调都用同一份邻居文件
  let wl = raw.ownerWhitelist ?? cfg.ownerWhitelist;
  if (wl && !path.isAbsolute(wl) && !/^[A-Za-z]:[\\/]/.test(wl)) {
    wl = path.resolve(path.dirname(file), wl);
  }
  return {
    channels: { ...cfg.channels, ...(raw.channels || {}) },
    ownerWhitelist: wl,
    extraRules: Array.isArray(raw.extraRules) ? raw.extraRules : cfg.extraRules
  };
}

export function parseArgs(argv) {
  const get = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    channel: get('--channel'),
    kind: get('--kind') || 'text',
    text: get('--text') || '',
    profile: get('--profile'),
    config: get('--config'),
    target: get('--target'),
    mode: get('--mode') || 'enforce',
    stdin: argv.includes('--stdin'),
    json: argv.includes('--json')
  };
}

function isOwner(channel, id, whitelistFile) {
  if (!whitelistFile || !id) return false;
  try {
    const tbl = JSON.parse(fs.readFileSync(whitelistFile, 'utf8'));
    const ids = Array.isArray(tbl[channel]) ? tbl[channel].map(String) : [];
    return ids.includes(String(id));
  } catch {
    return false; // 白名单读不到 = 不是主人，宁严勿松
  }
}

/** 纯判决：返回 {code, out}，不打印、不退出。便于单测。
 *  stdinText：--stdin 时从标准输入读进来的正文（长文本走这里，绕开命令行长度限制）。
 */
export function decide(argv, stdinText) {
  const a = parseArgs(argv);
  const text = a.stdin ? String(stdinText ?? '') : a.text;
  if (!a.channel) {
    return { code: 2, out: { ok: false, rule: 'H0-NO-CHANNEL', reason: '没给 --channel，判不了场景' } };
  }

  let cfg;
  try {
    cfg = loadConfig(a.config);
  } catch (e) {
    return { code: 2, out: { ok: false, rule: 'G0-BAD-CONFIG', reason: '配置读不了: ' + String(e.message || e).slice(0, 120) } };
  }

  const mapped = cfg.channels[a.channel] || { channel: a.channel, profile: 'strict' };
  const profile = a.profile || mapped.profile;
  const owner = isOwner(mapped.channel, a.target, cfg.ownerWhitelist);

  // 额外禁词先判：它们是这一侧自己的规则，不往外泄
  for (const r of cfg.extraRules) {
    try {
      const re = new RegExp(r.pattern, r.flags || '');
      if (re.test(text)) {
        const hit = { ok: false, rule: r.id || 'X-EXTRA', reason: r.why || '命中额外禁词', wouldBlock: true };
        return a.mode === 'dry'
          ? { code: 0, out: { ...hit, ok: true, dryRun: true } }
          : { code: 3, out: hit };
      }
    } catch {
      return { code: 2, out: { ok: false, rule: 'G1-BAD-RULE', reason: '额外禁词的正则写错了: ' + (r.id || '?') } };
    }
  }

  const r = evaluate({ channel: mapped.channel, kind: a.kind, text, owner, profile });

  if (a.mode === 'dry') {
    return { code: 0, out: { ok: true, rule: r.rule, reason: r.reason, wouldBlock: r.ok === false, dryRun: true, profile } };
  }
  return { code: r.ok ? 0 : 3, out: { ok: r.ok, rule: r.rule, reason: r.reason, profile } };
}

export function main(argv = process.argv.slice(2)) {
  try {
    // --stdin：正文从标准输入读，绕开命令行长度限制（抖音卡片那种整段文案）
    let stdinText;
    if (argv.includes('--stdin')) {
      try { stdinText = fs.readFileSync(0, 'utf8'); } catch { stdinText = ''; }
    }
    const { code, out } = decide(argv, stdinText);
    process.stdout.write(JSON.stringify(out) + '\n');
    process.exit(code);
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, rule: 'G9-GUARD-ERROR', reason: '闸自己出错了，按拦下处理: ' + String((e && e.message) || e).slice(0, 120) }) + '\n');
    process.exit(3);
  }
}

// 被直接执行时才跑；被 import 时只导出
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/bin/check.mjs')) main();

