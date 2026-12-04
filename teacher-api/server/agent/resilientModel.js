/**
 * resilientModel.js —— Agent 主脑的韧性模型调用层
 * ------------------------------------------------------------------
 * 三级策略，绝不让大面积 429/超时变成用户眼前的报错：
 *   L1 主模型（DeepSeek）调用，429 / 5xx / 超时 → 指数退避重试（带抖动）
 *   L2 重试耗尽 → 自动切换备用模型（豆包 Ark，同样支持 Function Calling）
 *   L3 备用模型也不可用 → 抛出降级信号，交给 AgentRouter 走确定性规划
 *
 * 每一次降级都会通过 ctx.onEvent 主动告知用户「已切换极速模式」，
 * 且同一请求内只告知一次，避免刷屏。
 */
import { getDeepSeekConfig } from '../deepseekClient.js'

const MAX_RETRIES = 2
const BASE_BACKOFF_MS = 700

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const jitter = (ms) => ms + Math.floor(Math.random() * ms * 0.4)

function notify(ctx, message, phase = 'degrade') {
  try { ctx.onEvent?.({ type: 'log', level: 'degrade', phase, message, at: new Date().toISOString() }) } catch { /* 忽略断连 */ }
}

/** 是否为可重试的瞬态错误（限流/服务端忙/网络超时）；402 余额不足与 401 不走重试 */
function isTransient(status, err) {
  if (status === 429 || (status >= 500 && status < 600)) return true
  const msg = String(err?.message || '')
  return /timeout|abort|ETIMEDOUT|ECONNRESET|network|fetch failed/i.test(msg)
}

async function postJson(url, apiKey, body, timeoutMs) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const text = await resp.text()
  let data = null
  try { data = JSON.parse(text) } catch { /* 保留原文用于报错 */ }
  return { ok: resp.ok, status: resp.status, text, data }
}

function extractMessage(data) {
  const message = data?.choices?.[0]?.message || {}
  return {
    ...message,
    _usage: data?.usage || null,
  }
}

function doubaoConfig() {
  const base = (process.env.DOUBAO_API_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/$/, '')
  const apiKey = (process.env.DOUBAO_API_KEY || process.env.ARK_API_KEY)?.trim()
  const model = (process.env.DOUBAO_TEXT_MODEL || process.env.DOUBAO_MODEL || '').trim()
  // 豆包 Ark 的 base 带 /api/v3 路径前缀，不能用 resolveChatCompletionsUrl（它会丢掉 path）。
  const url = /chat\/completions$/.test(base) ? base : `${base}/chat/completions`
  return { url, apiKey, model, ok: Boolean(apiKey && model) }
}

/**
 * 用 Function Calling 调用模型，内置重试 + 备用模型降级。
 * @returns {{message:object, model:string, provider:string, degraded:boolean, usage:object|null}}
 */
export async function callModelForAgent(messages, ctx = {}, options = {}) {
  const tools = options.tools || []
  const toolChoice = options.tool_choice || 'auto'
  const temperature = options.temperature ?? 0.1
  const maxTokens = options.max_tokens ?? 2200
  const timeoutMs = options.timeout_ms ?? 60000
  const cfg = getDeepSeekConfig()
  if (!cfg.apiKey) throw new Error('DEEPSEEK_API_KEY 未配置')

  const body = {
    model: cfg.model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: false,
    tools,
    tool_choice: toolChoice,
  }

  let lastErr = null
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const { ok, status, text, data } = await postJson(cfg.url, cfg.apiKey, body, timeoutMs)
      if (ok && data?.choices?.[0]?.message) {
        const message = extractMessage(data)
        return {
          message,
          model: cfg.model,
          provider: 'deepseek',
          degraded: Boolean(ctx._degraded),
          usage: message._usage,
        }
      }
      lastErr = new Error(`意图识别 HTTP ${status}：${String(text).slice(0, 200)}`)
      lastErr.status = status
      // 402 余额不足 / 401 鉴权失败：不重试，直接走备用模型
      if (status === 402 || status === 401) break
      if (!isTransient(status, lastErr)) break
    } catch (err) {
      lastErr = err
      if (!isTransient(null, err)) break
    }
    if (attempt < MAX_RETRIES) {
      const wait = jitter(BASE_BACKOFF_MS * (attempt + 1))
      console.warn(`[resilientModel] 主模型第 ${attempt + 1} 次失败，${wait}ms 后重试：${lastErr?.message}`)
      await sleep(wait)
    }
  }

  // ── L2：切备用模型（豆包 Ark，兼容 OpenAI tools 格式）──
  const backup = doubaoConfig()
  if (backup.ok) {
    if (!ctx._degraded) {
      ctx._degraded = true
      notify(ctx, '当前体验人数较多，我已为你切换极速模式，马上继续...')
    }
    console.warn('[resilientModel] 主模型不可用，降级豆包', { reason: lastErr?.message, model: backup.model })
    try {
      const backupBody = {
        model: backup.model,
        messages,
        temperature,
        max_tokens: maxTokens,
        stream: false,
        tools,
        tool_choice: toolChoice,
      }
      const { ok, status, text, data } = await postJson(backup.url, backup.apiKey, backupBody, timeoutMs)
      if (ok && data?.choices?.[0]?.message) {
        const message = extractMessage(data)
        return { message, model: backup.model, provider: 'doubao', degraded: true, usage: message._usage }
      }
      throw new Error(`备用模型 HTTP ${status}：${String(text).slice(0, 200)}`)
    } catch (err) {
      lastErr = err
    }
  }

  // ── L3：全部不可用，抛给 AgentRouter 走确定性降级 ──
  const err = new Error(`AI 模型均不可用（主模型：${lastErr?.message || '未知'}）`)
  err.cause = lastErr
  err.degraded = true
  throw err
}

export default { callModelForAgent }
