import { resolveTeacherApiBase } from '../resolveTeacherApiBase.js'
import { markDecomposeTaskFailed } from './decomposeTaskStore.js'

export function getDecomposeProcessSecret() {
  return process.env.DECOMPOSE_PROCESS_SECRET || ''
}

/**
 * 解析 decompose-process worker 绝对 URL
 * 优先级（与 batchTrigger.js 保持一致）：
 *   1. DECOMPOSE_PROCESS_URL 显式配置
 *   2. TEACHER_API_URL / VITE_TEACHER_API_URL / https://api.huqiyunshiai.online
 * 不使用 VERCEL_URL（*.vercel.app 预览域易导致内部回调 401）
 */
function resolveDecomposeProcessUrl() {
  if (process.env.DECOMPOSE_PROCESS_URL) {
    return process.env.DECOMPOSE_PROCESS_URL.replace(/\/$/, '')
  }

  return `${resolveTeacherApiBase()}/api/decompose-process`
}

/**
 * 触发后台拆题（HTTP self-call）
 * 与 batchTrigger 保持一致的健壮模式：
 *   - 多级 URL 解析
 *   - 30s 超时
 *   - HTTP 状态检查 + 详细日志
 *   - 指数退避重试（最多 3 次：1s/3s/9s）
 *   - 全部失败则标记任务 failed，避免永久卡在 processing
 */
const RETRY_DELAYS_MS = [1000, 3000, 9000]

export async function triggerDecomposeProcess(taskId) {
  const url = resolveDecomposeProcessUrl()
  const secret = getDecomposeProcessSecret()
  const headers = { 'Content-Type': 'application/json' }
  if (secret) headers['x-decompose-process-secret'] = secret

  console.log('[decomposeTrigger] 触发后台拆题', {
    taskId,
    url,
    hasSecret: Boolean(secret),
    retries: RETRY_DELAYS_MS.length,
    env: {
      TEACHER_API_URL: process.env.TEACHER_API_URL || '(not set)',
      VITE_TEACHER_API_URL: process.env.VITE_TEACHER_API_URL || '(not set)',
      DECOMPOSE_PROCESS_URL: process.env.DECOMPOSE_PROCESS_URL || '(not set)',
      resolvedBase: resolveTeacherApiBase(),
    },
  })

  let lastError = null
  let lastStatus = null
  let lastBodyPreview = ''

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) {
      const delayMs = RETRY_DELAYS_MS[attempt - 1]
      console.warn(`[decomposeTrigger] 第 ${attempt} 次重试，${delayMs}ms 后发起`, { taskId })
      await new Promise((r) => setTimeout(r, delayMs))
    }

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ taskId }),
        signal: AbortSignal.timeout(30000),
      })

      const bodyPreview = (await response.text()).slice(0, 400)
      console.log('[decomposeTrigger] 触发响应', {
        taskId,
        url,
        attempt,
        status: response.status,
        ok: response.ok,
        bodyPreview,
      })

      if (response.ok) return { success: true, taskId, attempt }

      lastStatus = response.status
      lastBodyPreview = bodyPreview
      console.error('[decomposeTrigger] 触发失败（非2xx）', {
        taskId,
        url,
        attempt,
        status: response.status,
        bodyPreview,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const name = err instanceof Error ? err.name : 'Unknown'
      lastError = msg
      console.error('[decomposeTrigger] 触发网络异常', {
        taskId,
        url,
        attempt,
        errorName: name,
        error: msg,
        hint: name === 'AbortError' ? '请求超时（30s），Vercel 可能正在排队'
          : name === 'TypeError' ? 'DNS/网络不可达，请检查 TEACHER_API_URL 配置'
          : '',
      })
    }
  }

  // 全部尝试失败：标记任务 failed，避免永久卡在 processing
  const reason = lastError
    ? `触发后台拆题失败（网络异常）: ${lastError}`
    : `触发后台拆题失败（HTTP ${lastStatus}）: ${lastBodyPreview.slice(0, 200)}`
  console.error('[decomposeTrigger] 重试全部失败，标记任务 failed', { taskId, reason })
  try {
    await markDecomposeTaskFailed(taskId, reason)
  } catch (markErr) {
    console.error('[decomposeTrigger] 标记 failed 也失败（交由 auto-retry 兜底）', {
      taskId,
      msg: markErr instanceof Error ? markErr.message : String(markErr),
    })
  }
  return { success: false, taskId, reason }
}

export function verifyDecomposeProcessSecret(req) {
  const secret = getDecomposeProcessSecret()
  if (!secret) return true
  return req.headers?.['x-decompose-process-secret'] === secret
}
