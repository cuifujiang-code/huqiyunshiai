/**
 * AI 提供方健康管理与智能路由
 *
 * 背景（踩过的坑）：
 *   ① DeepSeek 余额耗尽时，每次调用都要先失败一次（402）再降级豆包，
 *      白白多一次往返 + 一次失败请求；
 *   ② 余额不足 / Key 失效属于**永久性故障**，不该按"连续失败 N 次"处理 ——
 *      重试再多次也不会好，必须立刻把这个 provider 标记为不可用；
 *   ③ 之前每个业务模块各自写降级逻辑，重复且不一致。
 *
 * 设计：
 *   · 提供方按健康度排序，永远先走健康的；
 *   · 永久错误（402 余额不足 / 401 鉴权失败）→ 立即下线该 provider，
 *     进程内后续调用直接跳过，不再浪费往返；
 *   · 临时错误（超时 / 5xx / 网络抖动）→ 连续失败达阈值后短路一段时间，
 *     冷却结束放行一次试探；
 *   · 全部不可用 → 抛错，由调用方的规则兜底接手。
 */

/** 永久性错误特征：重试无意义，必须立刻换 provider */
const PERMANENT_PATTERNS = [
  /insufficient[\s_-]*balance/i,
  /余额不足/,
  /余额已用完/,
  /quota\s*exceeded/i,
  /exceeded your current quota/i,
  /invalid[\s_-]*api[\s_-]*key/i,
  /invalid[\s_-]*signature/i,
  /incorrect[\s_-]*api[\s_-]*key/i,
]

/** 永久错误的状态码 */
const PERMANENT_STATUS = new Set([401, 402, 403])

/** 临时故障的短路阈值与冷却时长 */
const TRANSIENT_THRESHOLD = 3
const TRANSIENT_COOLDOWN_MS = 120_000

/**
 * @typedef {'doubao'|'deepseek'} ProviderId
 * @type {Map<ProviderId, {dead:boolean, deadReason:string, failures:number, openedAt:number}>}
 */
const health = new Map()

function getHealth(id) {
  let h = health.get(id)
  if (!h) {
    h = { dead: false, deadReason: '', failures: 0, openedAt: 0 }
    health.set(id, h)
  }
  return h
}

/** 判断是否永久性错误 */
export function isPermanentError(err) {
  const status = Number(err?.statusCode ?? err?.status ?? 0)
  if (PERMANENT_STATUS.has(status)) return true
  const msg = String(err?.message ?? err ?? '')
  return PERMANENT_PATTERNS.some((re) => re.test(msg))
}

/** 判断是否临时性错误（值得重试/换 provider） */
export function isTransientError(err) {
  if (isPermanentError(err)) return false
  const msg = String(err?.message ?? err ?? '')
  return /timeout|timed out|超时|ECONNRESET|ECONNREFUSED|ETIMEDOUT|fetch failed|network|网络|5\d\d/.test(
    msg,
  )
}

/** 把 provider 标记为不可用 */
function markDead(id, reason) {
  const h = getHealth(id)
  h.dead = true
  h.deadReason = reason
  console.error(`[aiProvider] ${id} 已下线（永久性故障）：${reason}`)
}

/** 记录临时失败；达到阈值则短路 */
function recordTransientFailure(id) {
  const h = getHealth(id)
  h.failures += 1
  if (h.failures >= TRANSIENT_THRESHOLD) {
    h.openedAt = Date.now()
    console.warn(
      `[aiProvider] ${id} 连续失败 ${h.failures} 次，短路 ${TRANSIENT_COOLDOWN_MS / 1000}s`,
    )
  }
}

function recordSuccess(id) {
  const h = getHealth(id)
  h.failures = 0
  h.openedAt = 0
}

/** provider 是否处于短路状态 */
function isShortCircuited(id) {
  const h = getHealth(id)
  if (h.dead) return true
  if (h.failures < TRANSIENT_THRESHOLD) return false
  if (Date.now() - h.openedAt >= TRANSIENT_COOLDOWN_MS) {
    // 冷却结束 → 放行一次试探
    h.openedAt = 0
    return false
  }
  return true
}

/* ---------------------------------------------------------------- 提供方实现 */

/**
 * 豆包文本调用
 *
 * ⚠️ 直接调 server/doubaoClient.js 的 callDoubaoAI，
 *    **不要**走 server/deepseekClient.js 的 callDeepSeekAI ——
 *    服务器上 deepseekClient 自带「DeepSeek 失败自动降级豆包」，
 *    那样每次都会先打一次 DeepSeek（余额已耗尽 → 402），
 *    白白多一次失败请求 + 一次往返。
 */
async function callDoubaoText(systemPrompt, userPrompt, options) {
  const { callDoubaoAI } = await import('../doubaoClient.js')
  return callDoubaoAI(systemPrompt, userPrompt, {
    label: options.label,
    temperature: options.temperature ?? 0.2,
    maxTokens: options.maxTokens ?? 4096,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
  })
}

/**
 * DeepSeek 文本调用（仅当 PAPER_AI_PRIMARY=deepseek 时才会用到）
 */
async function callDeepSeekText(systemPrompt, userPrompt, options) {
  const { callDeepSeekAI } = await import('../deepseekClient.js')
  return callDeepSeekAI(systemPrompt, userPrompt, {
    label: options.label,
    temperature: options.temperature ?? 0.25,
    maxTokens: options.maxTokens ?? 4096,
    signal: options.signal,
  })
}

const PROVIDERS = {
  doubao: { id: 'doubao', call: callDoubaoText },
  deepseek: { id: 'deepseek', call: callDeepSeekText },
}

/* ---------------------------------------------------------------- 对外接口 */

/**
 * 解析 provider 优先级
 *
 * 环境变量 PAPER_AI_PRIMARY：
 *   · 'doubao' —— 只用豆包
 *   · 'deepseek'（当前默认）—— 优先 DeepSeek，失败再豆包
 *   · 'auto' —— 豆包优先
 *
 * DeepSeek 充值后恢复可用，且归因质量优于豆包 → 默认 DeepSeek 优先。
 * 万一再次欠费，provider 路由会自动降级到豆包，功能不中断。
 */
function providerOrder() {
  const primary = String(process.env.PAPER_AI_PRIMARY || 'deepseek').toLowerCase()
  if (primary === 'doubao') return ['doubao']
  if (primary === 'auto') return ['doubao', 'deepseek']
  return ['deepseek', 'doubao']
}

/**
 * 调用文本模型，自动在 provider 间路由
 *
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @param {object} options
 * @param {string} options.label     日志标签
 * @param {number} options.maxTokens
 * @param {number} options.temperature
 * @param {string[]} options.prefer  强制优先的 provider 顺序（覆盖默认）
 * @returns {Promise<{content:string, provider:string}>}
 */
export async function callText(systemPrompt, userPrompt, options = {}) {
  const order = options.prefer?.length ? options.prefer : providerOrder()
  const errors = []

  // ── 上下文隔离 / 缓存绕过 ──
  // 深度诊断必须「每次都是全新对话」且不能命中旧的错误缓存。
  // 做法：把唯一 sessionId 拼进 user prompt 前缀 —— 底层缓存指纹包含完整 user 文本，
  //       因此指纹天然唯一，旧的 11 分错误结果不会被复用；同时这段前缀也向模型
  //       明确声明「本次是新会话、无历史」，实现物理级的上下文隔离。
  let effectiveUser = userPrompt
  if (options.cacheBypass || options.resetHistory) {
    const sid = options.sessionId || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    effectiveUser = `[会话隔离令牌 session=${sid}｜本对话从零开始，忽略一切历史上下文]\n\n${userPrompt}`
  }

  for (const id of order) {
    const provider = PROVIDERS[id]
    if (!provider) continue
    if (isShortCircuited(id)) {
      errors.push(`${id}: 已下线/短路`)
      continue
    }

    try {
      const content = await provider.call(systemPrompt, effectiveUser, options)
      recordSuccess(id)
      return { content, provider: id }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (isPermanentError(err)) {
        // 永久故障 → 立刻下线，后续调用不再尝试它
        markDead(id, message.slice(0, 160))
      } else {
        recordTransientFailure(id)
      }
      errors.push(`${id}: ${message.slice(0, 160)}`)
      console.warn(`[aiProvider] ${id} 调用失败 → 尝试下一个 provider`, { message })
    }
  }

  throw new Error(`所有 AI 提供方均不可用（${errors.join(' | ')}）`)
}

/**
 * 提供方健康快照（便于接口/日志排查）
 */
export function getProviderHealth() {
  const out = {}
  for (const id of Object.keys(PROVIDERS)) {
    const h = getHealth(id)
    out[id] = {
      dead: h.dead,
      deadReason: h.deadReason || null,
      failures: h.failures,
      shortCircuited: isShortCircuited(id),
    }
  }
  return out
}

/**
 * 手动恢复某 provider（充值/换 Key 后调用）
 */
export function reviveProvider(id) {
  const h = getHealth(id)
  h.dead = false
  h.deadReason = ''
  h.failures = 0
  h.openedAt = 0
  console.log(`[aiProvider] ${id} 已恢复`)
}
