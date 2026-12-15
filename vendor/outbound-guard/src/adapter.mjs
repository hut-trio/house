// outbound-guard · 公共底座接线
// 本文件只做两件事：往底座注册一条策略；策略里用底座的 verifyOwner 判「是不是主人」，
// 不信任调用方传进来的 targetIsOwner —— 这是早期实现里最容易漏的缺口。
//
// 底座（shared-guard）需要提供：
//   registerPolicy(name, fn) -> uninstall()
//   verifyOwner({ channel, id }) -> { ok, reason }
//
// 底座路径不写死在本文件里：传 { basePath } 或设环境变量 SHARED_GUARD_PATH。
import { pathToFileURL } from 'node:url';
import { evaluate } from './outbound-guard.mjs';

export const POLICY_NAME = 'outbound.guard';

/**
 * 用已加载的底座模块造一条策略（可注入，便于测试）。
 * @param {{registerPolicy:Function, verifyOwner:Function}} base
 */
export function createPolicy(base) {
  if (!base || typeof base.registerPolicy !== 'function') {
    throw new TypeError('createPolicy(base)：base 必须是 shared-guard 模块（需要 registerPolicy）');
  }

  function isOwner(rec) {
    if (typeof base.verifyOwner !== 'function') return false;
    try {
      return base.verifyOwner({ channel: rec.channel, id: rec.targetId }).ok === true;
    } catch {
      return false;
    }
  }

  function check(rec = {}) {
    const r = evaluate({
      channel: rec.channel,
      kind: rec.kind,
      text: rec.text,
      owner: isOwner(rec),
      // 档位由调用方按渠道给：内部工作群传 'internal'，对外一律不传（默认 strict）
      profile: rec.profile
    });
    return r.ok ? { ok: true } : { ok: false, rule: r.rule, reason: r.reason, code: r.code };
  }

  let uninstallFn = null;
  return {
    name: POLICY_NAME,
    check,
    install() {
      if (!uninstallFn) uninstallFn = base.registerPolicy(POLICY_NAME, check);
      return uninstallFn;
    },
    uninstall() {
      if (uninstallFn) { uninstallFn(); uninstallFn = null; }
    }
  };
}

/** 按路径加载底座；不传路径时读 SHARED_GUARD_PATH。 */
export async function loadBase(basePath = process.env.SHARED_GUARD_PATH || process.env.SHARED_GUARD || '') {
  if (!basePath) {
    throw new Error('没有给出公共底座路径：传 { basePath } 或设环境变量 SHARED_GUARD_PATH');
  }
  return import(pathToFileURL(basePath).href);
}

/** 一步装好：加载底座 → 造策略 → 注册。返回可 uninstall 的策略对象。 */
export async function install({ basePath, base } = {}) {
  const mod = base || (await loadBase(basePath));
  const policy = createPolicy(mod);
  policy.install();
  return policy;
}
