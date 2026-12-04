/**
 * 试卷工具箱 · 付费生成缓存（一次付费，PDF / Word 双格式免费复下）
 *
 * 背景：勾选「逐题解析」后，老师往往会先后下载 PDF 和 Word。旧逻辑每个格式
 *       都重新 enforceCredits，用户被扣两次，属于典型的付费客诉点。
 *
 * 方案：前端在同一次「上传→解析」会话内生成 taskId，后端按
 *       userId + taskId + service + 内容指纹 缓存已付费的生成结果：
 *         - 命中缓存：直接复用解析结果，不再扣费、不再调用 AI；
 *         - 首次请求：fail-closed 扣费 → 生成 → 缓存；
 *         - 交付失败：未交付过任何格式则原路退款并清除缓存；
 *           已有其它格式成功交付则保留缓存，允许免费重试失败格式。
 *
 * 安全：缓存键绑定 userId（来自服务端 identity，不接受客户端自报），
 *       内容指纹绑定结构化 Markdown，换卷 / 刷新页面（新 taskId）都要重新付费。
 */
import { createHash, randomUUID } from 'node:crypto'
import { enforceCredits, withRefund } from '../teacher/walletGuard.js'
import { refundByConsumeRef } from '../teacher/walletStore.js'

const TTL_MS = 30 * 60 * 1000
const MAX_ENTRIES = 200

const entries = new Map()   // key -> { value, expiresAt, lastUsed, delivered:Set }
const inflight = new Map()  // key -> Promise，避免 PDF/Word 并发请求重复扣费

/** 客户端传来的 taskId 必须形如 UUID / 短 token，否则本次不复用（每次独立 key） */
export function resolveTaskId(raw) {
  const s = String(raw || '')
  return /^[A-Za-z0-9_-]{8,96}$/.test(s) ? s : ''
}

function contentFingerprint(service, structured) {
  const src = `${service}:${String(structured?.markdown || '')}`
  return createHash('sha256').update(src).digest('hex').slice(0, 16)
}

function buildKey({ userId, taskId, service, fingerprint }) {
  return `${userId}|${taskId}|${service}|${fingerprint}`
}

function getEntry(key) {
  const e = entries.get(key)
  if (!e) return null
  if (e.expiresAt < Date.now()) {
    entries.delete(key)
    return null
  }
  e.lastUsed = Date.now()
  return e
}

function setEntry(key, entry) {
  entries.set(key, entry)
  if (entries.size > MAX_ENTRIES) {
    const oldest = [...entries.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]
    if (oldest) entries.delete(oldest[0])
  }
}

export function deletePaidEntry(key) {
  if (key) entries.delete(key)
}

/** 某个格式交付成功后打标，用于判断交付失败是否该退款 */
export function markDelivered(key, format) {
  const e = key ? getEntry(key) : null
  if (e) e.delivered.add(String(format || 'file'))
}

/**
 * 确保本次生成已付费：
 * @returns {Promise<null|{result:any, charges:Array, charge:object, key:string, reused:boolean, fingerprint:string}>}
 *          null 表示 enforceCredits 已向客户端回错误响应（402/503），调用方必须立即 return
 */
export async function ensurePaidGeneration({ req, res, userId, taskId, service, action, structured, generateFn, deps = {} }) {
  const fingerprint = contentFingerprint(service, structured)
  const key = buildKey({
    userId: String(userId || ''),
    taskId: resolveTaskId(taskId) || `tmp-${randomUUID()}`,
    service,
    fingerprint,
  })

  const hit = getEntry(key)
  if (hit) {
    console.log('[paper-tools] 复用本次会话已付费生成，跳过扣费', { service, key: key.slice(0, 72) })
    return { ...hit.value, key, reused: true, fingerprint }
  }
  if (inflight.has(key)) return await inflight.get(key)

  const doEnforce = deps.enforceCredits || enforceCredits
  const doWithRefund = deps.withRefund || withRefund
  const task = (async () => {
    const charge = await doEnforce(req, res, action, userId)
    if (!charge) return null
    try {
      const result = await doWithRefund({ charge, userId, actionFn: () => generateFn(charge) })
      const value = {
        result,
        charge,
        charges: [{ action, amount: charge.amount, refId: charge.refId }],
      }
      setEntry(key, {
        value,
        fingerprint,
        expiresAt: Date.now() + TTL_MS,
        lastUsed: Date.now(),
        delivered: new Set(),
      })
      return { ...value, key, reused: false, fingerprint }
    } catch (e) {
      deletePaidEntry(key)
      throw e
    } finally {
      inflight.delete(key)
    }
  })()

  inflight.set(key, task)
  return await task
}

/**
 * 交付失败时的退款：只有「本次会话没有任何格式成功交付」才退，避免
 * 已拿到 Word 的用户再靠 PDF 失败白拿一份解析。
 * @returns {'no-entry'|'skip'|'refunded'}
 */
export async function refundPaidGeneration({ key, userId, deps = {} }) {
  const e = getEntry(key)
  if (!e) return 'no-entry'
  if (e.delivered.size > 0) return 'skip'
  const charge = e.value.charge
  if (charge?.ok && charge?.refId && !charge.free && !charge.duplicate) {
    const doRefund = deps.refundByConsumeRef || refundByConsumeRef
    const r = await doRefund({ userId, consumeRefId: charge.refId })
    console.log('[paper-tools] 交付失败，积分原路退还', { refId: charge.refId, ok: r?.ok })
  }
  deletePaidEntry(key)
  return 'refunded'
}
