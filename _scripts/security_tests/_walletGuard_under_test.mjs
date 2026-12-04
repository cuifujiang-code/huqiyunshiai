/**
 * 高算力动作的服务端计费拦截（防绕过前端）
 *
 * 用法：在端点校验参数之后、真正调用 AI / 生成文件之前：
 *   const { enforceCredits } = await import('./teacher/walletGuard.js')
 *   const charge = await enforceCredits(req, res, 'paper_deep_analysis', userId)
 *   if (!charge) return
 *   // charge.refId 用于生成失败时 refundByConsumeRef 原路退款
 *
 * ★ 2026-11-27 安全修复：refId 只能来自服务端（显式参数或自动生成）。
 *   旧版允许 body.walletRefId / x-wallet-ref，攻击者重放历史 refId 即可命中
 *   consumeCredits 的 duplicate 分支，让高算力动作免费执行。已彻底移除。
 *
 * ★ 2026-11-27 fail-close 改造：
 *   旧逻辑在钱包服务异常时 return {ok:true, degraded:true} 免费放行 —— 已被废除。
 *   现在任何计费异常一律拦截（503），绝不允许高算力动作在无法扣费时免费执行。
 */
import { randomUUID } from 'node:crypto'
import { consumeCredits, ACTION_COSTS, ACTION_LABELS } from 'file:///E:/%E5%8D%8E%E7%A5%BA%E4%BA%91%E5%B8%88AI/_scripts/security_tests/_walletStore_throwing.mjs'

/**
 * @returns {Promise<{ok:true, refId:string, balance:number, amount:number, free?:boolean}|null>}
 *          null 表示已向客户端回错误响应，调用方必须立即 return。
 */
export async function enforceCredits(req, res, action, userId, refId = '') {
  const cost = ACTION_COSTS[action]
  if (cost === undefined) {
    console.error('[walletGuard] 未知扣费动作，拒绝执行:', action)
    res.status(400).json({ success: false, code: 'UNKNOWN_ACTION', message: '未知的扣费动作' })
    return null
  }
  if (!userId) {
    res.status(400).json({ success: false, message: '缺少 userId，无法校验积分' })
    return null
  }
  // ★ 只接受服务端显式传入的 refId；客户端任何形式的 refId 一律不采信
  const finalRef = String(refId || `auto:${randomUUID()}`)
  try {
    const result = await consumeCredits({ userId: String(userId), action, refId: finalRef })
    if (!result.ok) {
      res.status(402).json({
        success: false,
        code: 'INSUFFICIENT_CREDITS',
        message: `积分不足：${ACTION_LABELS[action] || action} 需要 ${cost} 积分，当前余额 ${result.balance} 积分，请先充值`,
        balance: result.balance,
        required: cost,
      })
      return null
    }
    return {
      ok: true, refId: result.refId || finalRef, balance: result.balance,
      amount: result.amount, free: !!result.free, duplicate: !!result.duplicate,
    }
  } catch (e) {
    // ★ fail-close：计费服务异常时绝不免费放行
    console.error('[walletGuard] 钱包服务异常，拦截本次请求（fail-close）:', e?.message || e)
    res.status(503).json({
      success: false,
      code: 'WALLET_UNAVAILABLE',
      message: '计费服务暂时不可用，为保护平台与用户权益，本次请求已拦截，请稍后重试',
    })
    return null
  }
}

/**
 * ★ 包装生成动作：失败必退款。
 * 只在 charge 成功扣费后执行 actionFn；若 actionFn 抛错或返回 {failed:true}，
 * 按 charge.refId 原路退还积分，随后把原始错误抛出/回传。
 *
 * @param {object} opts
 * @param {object|null} opts.charge  enforceCredits 的返回值
 * @param {string} opts.userId
 * @param {Function} opts.actionFn  实际生成函数（async）
 * @param {object} [opts.res]
 */
export async function withRefund({ charge, userId, actionFn, res, quotaRefId = '' }) {
  try {
    const result = await actionFn()
    // 生成函数显式标记失败（如 AI 校验不通过）也视为失败
    if (result && (result.failed === true || result.validationFailed === true)) {
      await doRefund({ charge, userId, quotaRefId })
      return { ...result, refunded: true }
    }
    return result
  } catch (e) {
    await doRefund({ charge, userId, quotaRefId })
    throw e
  }
}

async function doRefund({ charge, userId, quotaRefId = '' }) {
  if (charge?.ok && charge?.refId && !charge.free && !charge.duplicate) {
    try {
      const { refundByConsumeRef } = await import('./walletStore.js')
      const r = await refundByConsumeRef({ userId, consumeRefId: charge.refId })
      console.log('[walletGuard] 生成失败退款完成', { userId, refId: charge.refId, ok: r.ok, amount: r.refundedAmount })
    } catch (e) {
      // 退款失败是严重事故，必须告警日志（生产应接监控）
      console.error('[walletGuard] ⚠️ 生成失败但积分退款失败，需人工介入:', e?.message || e, { userId, refId: charge.refId })
    }
  }
  // ★ 会员额度同步冲正：与积分钱包用同一个业务 refId，失败时两套体系一起回退
  if (quotaRefId) {
    try {
      const { refundQuota } = await import('./quotaStore.js')
      const r = await refundQuota({ userId, consumeRefId: quotaRefId })
      console.log('[walletGuard] 生成失败额度冲正完成', { userId, quotaRefId, ok: r.ok })
    } catch (e) {
      console.error('[walletGuard] ⚠️ 生成失败但额度冲正失败，需人工介入:', e?.message || e, { userId, quotaRefId })
    }
  }
}
