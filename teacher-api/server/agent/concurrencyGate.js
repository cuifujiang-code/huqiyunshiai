/**
 * concurrencyGate.js —— 全局并发闸门 + 墙钟预算
 * ===============================================
 * 背景（P0 审查结论）：
 *   adminQualityRoute 曾经同步 await 直连指挥官，多个请求并发 → 每条流水线各自
 *   起 Puppeteer + 多次多模态调用，内存线性堆叠，随时 OOM 雪崩。
 *
 * 铁律：
 *   1. 同一时刻最多 COMMANDER_MAX_CONCURRENCY（默认 3）条自愈流水线在跑，其余排队。
 *   2. 每条流水线有墙钟总预算（默认 6 分钟），超时触发 AbortController，
 *      把 signal 一路传到 fetch，**真正掐断**底层请求，不留僵尸任务。
 */
import pLimit from 'p-limit'

const MAX = Math.max(1, Number(process.env.COMMANDER_MAX_CONCURRENCY) || 3)

/** 全局唯一的流水线闸门 */
export const pipelineLimit = pLimit(MAX)

/** 默认墙钟预算：6 分钟 */
export const DEFAULT_BUDGET_MS = Math.max(60000, Number(process.env.COMMANDER_BUDGET_MS) || 6 * 60 * 1000)

export function gateStats() {
  return {
    max: MAX,
    active: pipelineLimit.activeCount,
    pending: pipelineLimit.pendingCount,
  }
}

/**
 * 创建一条带墙钟预算的 deadline。
 * @param {number} ms
 * @param {string} label
 */
export function makeDeadline(ms = DEFAULT_BUDGET_MS, label = 'commander') {
  const controller = new AbortController()
  const startedAt = Date.now()
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    // reason 在 Node 18+ 可传；旧版忽略也不影响 abort
    try { controller.abort(new Error('WALL_CLOCK_BUDGET_EXCEEDED')) } catch { controller.abort() }
  }, ms)
  if (typeof timer.unref === 'function') timer.unref()

  return {
    signal: controller.signal,
    controller,
    budgetMs: ms,
    startedAt,
    expired: () => expired || controller.signal.aborted,
    remaining: () => Math.max(0, ms - (Date.now() - startedAt)),
    clear: () => clearTimeout(timer),
    throwIfExpired() {
      if (expired || controller.signal.aborted) {
        const e = new Error(`${label} 超过墙钟预算 ${Math.round(ms / 1000)}s，已强制中止`)
        e.code = 'WALL_CLOCK_BUDGET_EXCEEDED'
        throw e
      }
    },
  }
}

export default { pipelineLimit, gateStats, makeDeadline, DEFAULT_BUDGET_MS }
