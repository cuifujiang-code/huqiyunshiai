/**
 * AI 提供方降级层：DeepSeek 余额不足（HTTP 402）时自动切换豆包（Ark）。
 *
 * 为什么独立成模块：
 * - doubaoClient.js 已经依赖 deepseekClient.js，若 deepseekClient 反向 import
 *   doubaoClient 会形成循环依赖；本模块不 import deepseekClient.js，
 *   保持依赖单向 doubaoClient → deepseekClient → aiFallback
 * - 集中在一处，拆题 / OCR 校正 / 视觉公式识别 / 讲解脚本 等所有调用点
 *   都能自动获得降级能力，无需逐个改造
 */

const DOUBAO_BASE_URL = (process.env.DOUBAO_API_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/$/, '')

/** 判断是否为「余额不足」类错误（可降级到豆包） */
export function isBalanceError(err) {
  if (!err) return false
  if (err.statusCode === 402) return true
  const msg = String(err.message || '')
  return /HTTP 402/.test(msg) && /Insufficient Balance/i.test(msg)
}

export function isDoubaoTextConfigured() {
  const key = process.env.DOUBAO_API_KEY?.trim()
  const model = process.env.DOUBAO_TEXT_MODEL || process.env.DOUBAO_MODEL || process.env.DOUBAO_VISION_MODEL
  return Boolean(key && String(model || '').trim())
}

export function isDoubaoVisionConfigured() {
  const key = process.env.DOUBAO_API_KEY?.trim()
  const model = process.env.DOUBAO_VISION_MODEL || process.env.DOUBAO_TEXT_MODEL
  return Boolean(key && String(model || '').trim())
}

/** 兼容 data URL 与裸 base64 两种入参 */
function normalizeImagePayload(imageBase64, mimeType) {
  const raw = String(imageBase64 ?? '').trim()
  if (raw.startsWith('data:')) {
    const m = raw.match(/^data:([^;]+);base64,(.*)$/is)
    if (m) return { base64: m[2].replace(/\s/g, ''), mimeType: m[1] }
  }
  return { base64: raw.replace(/\s/g, ''), mimeType: mimeType || 'image/png' }
}

async function arkChat({ model, messages, temperature, maxTokens, timeoutMs, label }) {
  const apiKey = process.env.DOUBAO_API_KEY?.trim()
  if (!apiKey) throw new Error('DOUBAO_API_KEY 未配置')

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`${DOUBAO_BASE_URL}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages, temperature, max_tokens: maxTokens, stream: false }),
    })
    const text = await res.text()
    if (!res.ok) {
      throw new Error(`${label} HTTP ${res.status}: ${text.slice(0, 300)}`)
    }
    const data = JSON.parse(text)
    const content = data?.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) {
      throw new Error(`${label} 返回空内容`)
    }
    return content.trim()
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`${label} 调用超时（${timeoutMs}ms）`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/** 豆包文本对话（降级用，不做反向降级，避免循环） */
export async function callDoubaoTextRaw(systemPrompt, userPrompt, options = {}) {
  const model = options.model
    || process.env.DOUBAO_TEXT_MODEL
    || process.env.DOUBAO_MODEL
    || process.env.DOUBAO_VISION_MODEL
  return arkChat({
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: options.temperature ?? 0.3,
    maxTokens: options.maxTokens ?? 4096,
    timeoutMs: options.timeoutMs ?? 120000,
    label: options.label || 'Doubao-Fallback',
  })
}

/** 豆包视觉识别（降级用） */
export async function callDoubaoVisionRaw(systemPrompt, userPrompt, imageBase64, mimeType = 'image/png', options = {}) {
  const model = options.model || process.env.DOUBAO_VISION_MODEL || process.env.DOUBAO_TEXT_MODEL
  const { base64, mimeType: resolvedMime } = normalizeImagePayload(imageBase64, mimeType)
  if (!base64) throw new Error('图片 Base64 为空')
  return arkChat({
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: userPrompt },
          { type: 'image_url', image_url: { url: `data:${resolvedMime};base64,${base64}` } },
        ],
      },
    ],
    temperature: options.temperature ?? 0.2,
    maxTokens: options.maxTokens ?? 4096,
    timeoutMs: options.timeoutMs ?? 120000,
    label: options.label || 'Doubao-Vision-Fallback',
  })
}
