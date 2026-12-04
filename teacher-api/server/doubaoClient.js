/**
 * 豆包 / 火山方舟统一客户端
 * - chat/completions：文本、视觉 OCR、Agent 备用模型
 * - images/generations：Seedream 文生图
 */
import { normalizeImageBase64 } from './deepseekClient.js'

const DEFAULT_TIMEOUT_MS = Number(process.env.HANDOUT_OCR_TIMEOUT_MS || 120000)

/** 规范化 API Key（去掉 Bearer 前缀、首尾空白） */
export function normalizeDoubaoApiKey(raw) {
  let key = String(raw ?? '').trim()
  if (/^bearer\s+/i.test(key)) key = key.replace(/^bearer\s+/i, '').trim()
  return key
}

export function getDoubaoVisionModelId() {
  return (
    process.env.DOUBAO_VISION_MODEL?.trim() ||
    process.env.DOUBAO_VISION_ENDPOINT?.trim() ||
    ''
  )
}

export function getDoubaoTextModelId() {
  return (
    process.env.DOUBAO_TEXT_MODEL?.trim() ||
    process.env.DOUBAO_MODEL?.trim() ||
    getDoubaoVisionModelId()
  )
}

/** 豆包 Seedream 图片生成模型（默认用户已开通的 pro 版本） */
export function getDoubaoImageModelId() {
  return process.env.DOUBAO_IMAGE_MODEL?.trim() || 'doubao-seedream-5-0-pro-260628'
}

function getDoubaoBaseUrl() {
  return (process.env.DOUBAO_API_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/$/, '')
}

function requireDoubaoApiKey() {
  const apiKey = normalizeDoubaoApiKey(process.env.DOUBAO_API_KEY || process.env.ARK_API_KEY)
  if (!apiKey) {
    throw new Error(
      'DOUBAO_API_KEY 未配置。请到火山方舟控制台 → API Key 管理 → 创建 API Key（模型推理专用，非 Coding Plan）',
    )
  }
  if (!/^(sk|ark)-[a-zA-Z0-9-]+$/.test(apiKey)) {
    throw new Error(
      'DOUBAO_API_KEY 格式异常：应以 sk- 或 ark- 开头，且不含空格或 Bearer 前缀。请从方舟控制台完整复制。',
    )
  }
  return apiKey
}

function requireDoubaoVisionModel() {
  const model = getDoubaoVisionModelId()
  if (!model) {
    throw new Error(
      'DOUBAO_VISION_MODEL 未配置。请在方舟控制台创建视觉推理接入点，将 ep-xxxxxxxx 填入 DOUBAO_VISION_MODEL。',
    )
  }
  return model
}

export function getDoubaoConfigSummary() {
  const apiKey = normalizeDoubaoApiKey(process.env.DOUBAO_API_KEY || process.env.ARK_API_KEY)
  return {
    hasApiKey: Boolean(apiKey),
    apiKeyPreview: apiKey ? `${apiKey.slice(0, 7)}…${apiKey.slice(-4)}` : '',
    baseUrl: getDoubaoBaseUrl(),
    visionModel: getDoubaoVisionModelId() || '(未配置)',
    textModel: getDoubaoTextModelId() || '(未配置)',
    imageModel: getDoubaoImageModelId(),
  }
}

export function isDoubaoConfigured() {
  return Boolean(normalizeDoubaoApiKey(process.env.DOUBAO_API_KEY || process.env.ARK_API_KEY)) && Boolean(getDoubaoVisionModelId())
}

function getDoubaoConfig(options = {}) {
  return {
    apiKey: requireDoubaoApiKey(),
    baseUrl: getDoubaoBaseUrl(),
    model: options.model || (options.forVision ? requireDoubaoVisionModel() : getDoubaoTextModelId() || requireDoubaoVisionModel()),
  }
}

async function parseChatResponse(response, label) {
  const text = await response.text()
  if (!response.ok) {
    let hint = ''
    if (response.status === 401) {
      hint =
        '。请确认：① Key 来自「方舟 → API Key 管理」（非 Coding Plan）；② 复制完整 sk-/ark- 密钥；③ 推理接入点 ep- 处于运行中'
    }
    throw new Error(`${label} HTTP ${response.status}: ${text.slice(0, 400)}${hint}`)
  }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`${label} 响应非 JSON`)
  }
  if (data?.usage) {
    try {
      const { recordUsage } = await import('./batch/aiTokenMeter.js')
      recordUsage({ provider: 'doubao', model: data?.model || '', label, usage: data.usage })
    } catch { /* 计量失败不影响主流程 */ }
  }
  const content = data?.choices?.[0]?.message?.content
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error(`${label} 返回空内容`)
  }
  return content.trim()
}

async function doubaoChatCompletions({ apiKey, baseUrl, model, body, label, timeoutMs, signal }) {
  const url = `${baseUrl}/chat/completions`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  // ★ 外部中止信号（指挥官墙钟超时 / 人工 abort）直接掐断 fetch
  const onExternalAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ ...body, model, stream: false }),
    })
    return parseChatResponse(response, label)
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`${label} 调用超时（${timeoutMs}ms）`)
    }
    throw err
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onExternalAbort)
  }
}

/** 启动/调试：验证豆包 Key + 视觉接入点是否可用 */
export async function validateDoubaoConnection() {
  const summary = getDoubaoConfigSummary()
  if (!summary.hasApiKey) {
    return { ok: false, ...summary, message: 'DOUBAO_API_KEY 未配置' }
  }
  if (!getDoubaoVisionModelId()) {
    return { ok: false, ...summary, message: 'DOUBAO_VISION_MODEL 未配置' }
  }

  const { apiKey, baseUrl, model } = getDoubaoConfig({ forVision: true })
  try {
    const content = await doubaoChatCompletions({
      apiKey,
      baseUrl,
      model,
      label: 'Doubao-HealthCheck',
      timeoutMs: 20000,
      body: {
        messages: [{ role: 'user', content: '回复 OK' }],
        max_tokens: 8,
        temperature: 0,
      },
    })
    return { ok: true, ...summary, message: '豆包连接正常', sample: content.slice(0, 40) }
  } catch (err) {
    return {
      ok: false,
      ...summary,
      message: err instanceof Error ? err.message : String(err),
    }
  }
}

/** 豆包多模态视觉识别 */
export async function callDoubaoVisionAI(systemPrompt, userPrompt, imageBase64, mimeType = 'image/png', options = {}) {
  const { apiKey, baseUrl, model } = getDoubaoConfig({ ...options, forVision: true })
  const { base64, mimeType: resolvedMime } = normalizeImageBase64(imageBase64, mimeType)
  if (!base64) throw new Error('图片 Base64 为空')

  // 缓存：同一张图 + 同一提示 → 直接复用上次结果，不再二次付费
  const { withCache } = await import('./aiCache.js')
  const cached = await withCache(
    {
      provider: 'doubao',
      model,
      system: systemPrompt,
      user: userPrompt,
      images: [{ base64, mimeType: resolvedMime }],
      params: {
        maxTokens: options.maxTokens ?? 4096,
        temperature: options.temperature ?? 0.2,
      },
      label: options.label || 'Doubao-Vision',
    },
    () =>
      doubaoChatCompletions({
        apiKey,
        baseUrl,
        model,
        label: options.label || 'Doubao-Vision',
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        signal: options.signal,
        body: {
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
          max_tokens: options.maxTokens ?? 4096,
        },
      }),
  )
  return cached.content
}

/**
 * 豆包多模态视觉识别（多图）
 * @param {string} systemPrompt 系统提示
 * @param {string} userPrompt 用户提示
 * @param {Array<{base64:string, mimeType?:string, label?:string}>} images 多张图片（按顺序）
 * @param {object} options
 */
export async function callDoubaoVisionMultiAI(systemPrompt, userPrompt, images = [], options = {}) {
  const { apiKey, baseUrl, model } = getDoubaoConfig({ ...options, forVision: true })
  const list = Array.isArray(images) ? images.filter((i) => i?.base64) : []
  if (!list.length) throw new Error('多模态视觉调用缺少图片')

  const content = [{ type: 'text', text: userPrompt }]
  const cacheImages = []
  for (const [i, img] of list.entries()) {
    const { base64, mimeType: resolvedMime } = normalizeImageBase64(img.base64, img.mimeType || 'image/png')
    if (!base64) continue
    const tag = img.label ? `（${img.label}）` : `（第 ${i + 1} 张）`
    content.push({ type: 'text', text: `以下是图片${tag}：` })
    content.push({ type: 'image_url', image_url: { url: `data:${resolvedMime};base64,${base64}` } })
    cacheImages.push({ base64, mimeType: resolvedMime })
  }

  // 缓存：同一批图 + 同一提示 → 复用上次结果
  const { withCache } = await import('./aiCache.js')
  const cached = await withCache(
    {
      provider: 'doubao',
      model,
      system: systemPrompt,
      user: userPrompt,
      images: cacheImages,
      params: {
        maxTokens: options.maxTokens ?? 4096,
        temperature: options.temperature ?? 0.2,
      },
      label: options.label || 'Doubao-Vision-Multi',
    },
    () =>
      doubaoChatCompletions({
        apiKey,
        baseUrl,
        model,
        label: options.label || 'Doubao-Vision-Multi',
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        body: {
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content },
          ],
          temperature: options.temperature ?? 0.2,
          max_tokens: options.maxTokens ?? 4096,
        },
      }),
  )
  return cached.content
}

/** 豆包文本对话（结构化 JSON 等） */
export async function callDoubaoAI(systemPrompt, userPrompt, options = {}) {
  const { apiKey, baseUrl, model } = getDoubaoConfig({ ...options, forVision: false })
  const textModel = options.textModel || model

  // 缓存：同一 prompt → 复用上次结果
  const { withCache } = await import('./aiCache.js')
  const cached = await withCache(
    {
      provider: 'doubao',
      model: textModel,
      system: systemPrompt,
      user: userPrompt,
      images: [],
      params: {
        maxTokens: options.maxTokens ?? 4096,
        temperature: options.temperature ?? 0.2,
      },
      label: options.label || 'Doubao',
    },
    () =>
      doubaoChatCompletions({
        apiKey,
        baseUrl,
        model: textModel,
        label: options.label || 'Doubao',
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        signal: options.signal,
        body: {
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          temperature: options.temperature ?? 0.2,
          max_tokens: options.maxTokens ?? 4096,
        },
      }),
  )
  return cached.content
}

/**
 * 豆包 Seedream 文生图（POST /api/v3/images/generations）
 * 体积较大的生成任务不进 aiCache，避免缓存撑爆。
 * @param {string} prompt 画面描述
 * @param {object} options { model, size, responseFormat, watermark, timeoutMs, extra }
 * @returns {Promise<{model:string,url:string,b64Json:string,size:string,outputFormat:string,usage:object|null,raw:object}>}
 */
export async function generateDoubaoImage(prompt, options = {}) {
  const text = String(prompt ?? '').trim()
  if (!text) throw new Error('豆包图片生成缺少 prompt')

  const { apiKey, baseUrl } = getDoubaoConfig({ model: options.model || getDoubaoImageModelId() })
  const model = options.model || getDoubaoImageModelId()
  const responseFormat = options.responseFormat || 'url'
  const timeoutMs = options.timeoutMs ?? 180000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        prompt: text,
        response_format: responseFormat,
        size: options.size || '2K',
        stream: false,
        watermark: options.watermark ?? true,
        ...(options.extra || {}),
      }),
    })
    const body = await response.text()
    if (!response.ok) {
      throw new Error(`豆包图片生成 HTTP ${response.status}: ${body.slice(0, 400)}`)
    }
    let data
    try {
      data = JSON.parse(body)
    } catch {
      throw new Error('豆包图片生成响应非 JSON')
    }
    const item = data?.data?.[0]
    if (!item) throw new Error('豆包图片生成返回空数据')
    return {
      model: data.model || model,
      url: item.url || '',
      b64Json: item.b64_json || '',
      size: item.size || options.size || '2K',
      outputFormat: item.output_format || '',
      usage: data.usage || null,
      raw: data,
    }
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`豆包图片生成超时（${timeoutMs}ms）`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}
