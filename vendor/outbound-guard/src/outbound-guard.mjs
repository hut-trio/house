// outbound-guard · 出口硬约束规则库
// 纯函数：不读文件、不写文件、不联网。owner 由调用方（公共底座）判定后传入。
// 公共底座 shared-guard 负责「谁是不是主人」和审计；这里只管规则本身。

export const GROUP_ALLOWED_KINDS = new Set(['text', 'sticker']);

export const RULES = [
  { id: 'H0-NO-CHANNEL', what: '没给 channel' },
  { id: 'H1-GROUP-ONLY-STICKER', what: '群聊只放文本和表情包' },
  { id: 'PII-PATH', what: '本机路径不外发' },
  { id: 'PII-PHONE', what: '手机号不外发' },
  { id: 'PII-QQ', what: 'QQ 号不外发' },
  { id: 'PII-LAN', what: '内网地址不外发' },
  { id: 'PII-IPV6', what: 'IPv6 地址不外发' },
  { id: 'H3-INTIMATE-SCOPE', what: '亲昵只对主人的一对一私聊' },
  { id: 'H4-NO-SOLICIT', what: '不导流、不留联系方式' }
];

const INTIMATE = /(抱抱|亲亲|撒娇|贴贴|要你|亲一个|抱紧|搂着|靠过来)/;

const PII = [
  {
    id: 'PII-PATH',
    re: /(?:(?<![A-Za-z])[A-Za-z]:[\\/][^\s"'<>]+|\\\\[A-Za-z0-9._-]+\\[^\s"']+|(?<![\w.\/:])\/(?:home|root|Users|etc|var|opt|srv|tmp|mnt|media|usr|bin|sbin|lib|proc|sys|dev|run|boot)\/[^\s"']+|~\/[^\s"']+)/,
    why: '本机路径不外发'
  },
  { id: 'PII-PHONE', re: /(?<!\d)(?:\+?86[-\s]?)?1[3-9]\d(?:[-\s.]?\d{4}){2}(?!\d)/, why: '手机号不外发' },
  {
    id: 'PII-QQ',
    re: /(?<!\d)(?:\d{5,12}(?!\d)\s*(?:的)?\s*Q{1,2}|Q{1,2}\s*号?\s*[:：]?\s*\d{5,12}(?!\d))/i,
    why: 'QQ 号不外发'
  },
  { id: 'PII-LAN', re: /(?<!\d)(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?:\.\d{1,3})?(?!\d)/, why: '内网地址不外发' }
];

// IPv6：用结构校验，避免把 12:30:45 这类时间误判成地址。
function isIPv6(token) {
  const t = token.replace(/^\[|\]$/g, '').replace(/%[0-9A-Za-z._-]+$/, '');
  if (!t.includes(':')) return false;
  const parts = t.split('::');
  if (parts.length > 2) return false;
  const groups = (s) => (s ? s.split(':') : []);
  const hex = /^[0-9A-Fa-f]{1,4}$/;
  const head = groups(parts[0]);
  const tail = parts.length === 2 ? groups(parts[1]) : [];
  if (head.some((x) => !hex.test(x)) || tail.some((x) => !hex.test(x))) return false;
  if (parts.length === 2) return head.length + tail.length < 8;
  return head.length === 8;
}

function hasIPv6(text) {
  const m = text.match(/\[?[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?:%[0-9A-Za-z._-]+)?\]?/g);
  return !!m && m.some(isIPv6);
}

const SOLICIT = /(加我(微信|好友|好友呗)?|VX|微信号|扫码|二维码|私聊我|联系方式)/i;

// 渠道档位（2026-12-07 加，主人批）：
//   strict   默认。对外渠道（评论区、陌生人私聊、发布）用这套，路径一律不外发。
//   internal 自家工作群/内部协作渠道。路径是交活刚需，放行；号码、内网、QQ 照拦。
// 只放宽「本机路径」一条，其它规则一个字不改 —— 别把 internal 当"全放行"用。
export const PROFILES = {
  strict: { allowLocalPath: false },
  internal: { allowLocalPath: true }
};

/**
 * 判一条待发出的消息。
 * @param {{channel:'group'|'dm'|'comment'|string, kind?:string, text?:string, owner?:boolean, profile?:'strict'|'internal'}} m
 * @returns {{ok:true, rule:null, reason:null} | {ok:false, rule:string, reason:string, code:3}}
 */
export function evaluate(m = {}) {
  const channel = m.channel || '';
  const kind = m.kind || 'text';
  const text = String(m.text || '');
  const owner = m.owner === true;
  // 未知档位一律退回 strict（严的那档），不因拼错参数而放宽
  const profile = PROFILES[m.profile] ? m.profile : 'strict';

  if (!channel) return block('H0-NO-CHANNEL', '没给 channel，判不了在哪个场景');

  // H1 群里只允许表情包和文本
  if (channel === 'group' && !GROUP_ALLOWED_KINDS.has(kind)) {
    return block('H1-GROUP-ONLY-STICKER', '群聊只允许表情包；图片/文件请走私聊');
  }
  // H2 隐私：路径 / 手机号 / QQ 号 / 内网地址（任何渠道都拦，含主人私聊）
  //    例外：internal 档放行本机路径——工作群里报文件位置是刚需，不是事故。
  const allowPath = PROFILES[profile].allowLocalPath;
  for (const p of PII) {
    if (p.id === 'PII-PATH' && allowPath) continue;
    if (p.re.test(text)) return block(p.id, p.why);
  }
  if (hasIPv6(text)) return block('PII-IPV6', 'IPv6 地址不外发');
  // H3 亲昵词只对主人的一对一私聊。私有渠道 = 既不是群也不是评论区（具体渠道名由底座白名单定）
  const isPrivate = channel !== 'group' && channel !== 'comment';
  if (INTIMATE.test(text) && !(isPrivate && owner)) {
    return block('H3-INTIMATE-SCOPE', '亲昵只对主人的一对一私聊；这里要收着');
  }
  // H4 不导流、不留联系方式
  if (SOLICIT.test(text)) return block('H4-NO-SOLICIT', '不导流、不留联系方式');

  return { ok: true, rule: null, reason: null };
}

function block(rule, reason) {
  return { ok: false, rule, reason, code: 3 };
}

// 兼容旧调用：targetIsOwner 由调用方传（真实场景请走 adapter，由底座 verifyOwner 判定）
export function checkOutbound(msg = {}) {
  return evaluate({ ...msg, owner: msg.targetIsOwner === true });
}
