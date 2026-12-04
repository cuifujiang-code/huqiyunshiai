/**
 * AI 提供商运行时熔断器（P1-15）
 *
 * 设计：
 * - 每个提供方（如 doubao-text / doubao-vision）一个独立熔断器
 * - closed（正常）→ 连续失败达到阈值 → open（开路，直接走降级）→ 冷却期过 → half-open（放行一次试探）
 * - 成功一次即完全复位
 *
 * 环境变量：
 * - AI_BREAKER_THRESHOLD     连续失败阈值（默认 3）
 * - AI_BREAKER_COOLDOWN_MS   开路冷却时长（默认 120000，即 2 分钟）
 * - AI_FALLBACK_DISABLED=1   全局关闭降级（调试用）
 */

const THRESHOLD = Math.max(1, Number(process.env.AI_BREAKER_THRESHOLD || 3))
const COOLDOWN_MS = Math.max(1000, Number(process.env.AI_BREAKER_COOLDOWN_MS || 120000))

/** @type {Map<string, { failures: number, openedAt: number, halfOpen: boolean }>} */
const breakers = new Map()

function getState(name) {
  let state = breakers.get(name)
  if (!state) {
    state = { failures: 0, openedAt: 0, halfOpen: false }
    breakers.set(name, state)
  }
  return state
}

export function isFallbackDisabled() {
  return /^(1|true|yes)$/i.test(String(process.env.AI_FALLBACK_DISABLED ?? ''))
}

/** 熔断器是否处于 open（拦截主提供方）状态；冷却期过后进入 half-open 放行一次试探 */
export function isBreakerOpen(name) {
  const state = getState(name)
  if (state.failures < THRESHOLD) return false
  if (Date.now() - state.openedAt >= COOLDOWN_MS) {
    // 冷却结束：half-open，放行一次试探
    if (!state.halfOpen) {
      state.halfOpen = true
      return false
    }
    return true
  }
  return true
}

export function recordBreakerSuccess(name) {
  const state = getState(name)
  state.failures = 0
  state.openedAt = 0
  state.halfOpen = false
}

export function recordBreakerFailure(name) {
  const state = getState(name)
  state.failures += 1
  state.halfOpen = false
  if (state.failures === THRESHOLD) {
    state.openedAt = Date.now()
    console.warn(`[aiCircuitBreaker] ${name} 连续失败 ${state.failures} 次，熔断开路 ${COOLDOWN_MS}ms 内直接走降级`)
  }
}

export function getBreakerSnapshot() {
  const snapshot = {}
  for (const [name, state] of breakers) {
    snapshot[name] = {
      failures: state.failures,
      open: isBreakerOpen(name),
      openedAt: state.openedAt || null,
    }
  }
  return snapshot
}

/**
 * 带熔断 + 降级的调用封装
 *
 * @param {string} name 熔断器名称（按提供方+用途区分）
 * @param {() => Promise<any>} primary 主提供方调用
 * @param {() => Promise<any> | null} fallback 降级调用（为 null 时直接抛主调用错误）
 * @returns {Promise<any>}
 */
export async function callWithFallback(name, primary, fallback) {
  const useFallbackFn = typeof fallback === 'function' && !isFallbackDisabled()

  // 熔断开路：直接走降级，不再打主提供方
  if (isBreakerOpen(name)) {
    if (useFallbackFn) {
      console.warn(`[aiCircuitBreaker] ${name} 熔断开路中，直接降级`)
      return fallback()
    }
    throw new Error(`[aiCircuitBreaker] ${name} 熔断开路且未配置降级`)
  }

  try {
    const result = await primary()
    recordBreakerSuccess(name)
    return result
  } catch (err) {
    recordBreakerFailure(name)
    const message = err instanceof Error ? err.message : String(err)

    if (!useFallbackFn) throw err

    console.warn(`[aiCircuitBreaker] ${name} 主调用失败，降级到备用提供方`, {
      message,
      failures: getState(name).failures,
    })
    try {
      return await fallback()
    } catch (fallbackErr) {
      const fbMessage = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
      console.error(`[aiCircuitBreaker] ${name} 降级调用也失败`, { message: fbMessage })
      const wrapped = new Error(`主提供方失败: ${message}；降级提供方失败: ${fbMessage}`)
      wrapped.cause = fallbackErr
      throw wrapped
    }
  }
}
