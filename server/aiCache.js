/**
 * AI 响应缓存 —— 避免同一请求二次付费
 *
 * 问题背景：
 *   同一份试卷反复分析、同一个答题卷反复上传，都会重复调用 AI。
 *   每次调用都是真金白银，而 AI 对**同一输入**的输出是确定性的
 *   （temperature 低、同一 prompt、同一图片）—— 没有必要重复付费。
 *
 * 设计：
 *   · **指纹键**：对「provider + 模型 + 系统提示 + 用户提示 + 图片字节 + 关键参数」
 *     做 SHA-256。同样的输入 → 同样的键。
 *   · **两级存储**：
 *       内存 Map（快，进程内命中）
 *       磁盘 JSON（PM2 重启后仍命中，跨进程复用）
 *   · **只缓存成功响应**：失败/空响应不写缓存，避免把错误固化。
 *   · **TTL 过期**：默认 7 天（可配 AI_CACHE_TTL_HOURS）。
 *   · **可关闭**：AI_CACHE_DISABLED=1。
 *
 * 注意：只缓存「相同输入」的结果，不做语义近似匹配 ——
 *   近似匹配可能把不同的题判成同一个，代价远大于省下的钱。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DISABLED = /^(1|true|yes)$/i.test(String(process.env.AI_CACHE_DISABLED ?? ''))
const TTL_MS = Math.max(0, Number(process.env.AI_CACHE_TTL_HOURS || 168)) * 3600_000
/** 内存层最大条数（防止无限增长） */
const MEM_MAX = Number(process.env.AI_CACHE_MEM_MAX || 300)
/** 磁盘层最大文件数 */
const DISK_MAX = Number(process.env.AI_CACHE_DISK_MAX || 2000)

/** 缓存目录：默认放在项目 storage 下 */
function cacheDir() {
  const custom = process.env.AI_CACHE_DIR?.trim()
  if (custom) return custom
  // ⚠️ 不能用 new URL(import.meta.url).pathname —— 中文路径会被 URL 编码成
  //    %E5%8D%8E… ，在 Windows 上会创建畸形目录。必须用 fileURLToPath。
  const here = path.dirname(fileURLToPath(import.meta.url))
  // server/aiCache.js → 上溯到仓库根 → storage/ai-cache
  return path.resolve(here, '..', 'storage', 'ai-cache')
}

/** @type {Map<string, {content:string, ts:number, provider:string, label:string}>} */
const mem = new Map()

let diskReady = false
let diskDir = ''

function ensureDisk() {
  if (diskReady) return diskDir
  try {
    diskDir = cacheDir()
    if (!fs.existsSync(diskDir)) fs.mkdirSync(diskDir, { recursive: true })
    diskReady = true
  } catch (err) {
    console.warn('[aiCache] 磁盘缓存不可用（仅用内存）:', err?.message || err)
    diskReady = false
    diskDir = ''
  }
  return diskDir
}

/**
 * 计算请求指纹
 * @param {object} p
 * @param {string} p.provider
 * @param {string} p.model
 * @param {string} p.system
 * @param {string} p.user
 * @param {Array} p.images  [{base64, mimeType}]
 * @param {object} p.params  {maxTokens, temperature, ...}
 */
export function fingerprint({ provider = '', model = '', system = '', user = '', images = [], params = {} } = {}) {
  const h = crypto.createHash('sha256')
  h.update(provider || '')
  h.update('\n')
  h.update(model || '')
  h.update('\n')
  h.update(system || '')
  h.update('\n')
  h.update(user || '')
  h.update('\n')
  // 图片用字节哈希，不把 base64 全文塞进 hash 输入（省内存）
  for (const img of images || []) {
    h.update('\nIMG:')
    const b64 = String(img?.base64 || '').replace(/^data:[^;]+;base64,/, '')
    h.update(crypto.createHash('sha256').update(b64).digest('hex'))
    h.update('|')
    h.update(String(img?.mimeType || ''))
  }
  // 其余参数（maxTokens/temperature 等）也参与指纹，避免不同参数串用
  const keys = Object.keys(params || {}).sort()
  for (const k of keys) {
    h.update('\n')
    h.update(k)
    h.update('=')
    h.update(String(params[k]))
  }
  return h.digest('hex')
}

function memGet(key) {
  const hit = mem.get(key)
  if (!hit) return null
  if (TTL_MS > 0 && Date.now() - hit.ts > TTL_MS) {
    mem.delete(key)
    return null
  }
  // LRU：命中后移到末尾
  mem.delete(key)
  mem.set(key, hit)
  return hit
}

function memSet(key, value) {
  mem.set(key, value)
  while (mem.size > MEM_MAX) {
    const oldest = mem.keys().next().value
    mem.delete(oldest)
  }
}

function diskPath(key) {
  const dir = ensureDisk()
  return dir ? path.join(dir, `${key}.json`) : ''
}

function diskGet(key) {
  const p = diskPath(key)
  if (!p) return null
  try {
    if (!fs.existsSync(p)) return null
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'))
    if (!raw?.content) return null
    if (TTL_MS > 0 && Date.now() - Number(raw.ts || 0) > TTL_MS) {
      try { fs.unlinkSync(p) } catch { /* ignore */ }
      return null
    }
    return raw
  } catch {
    return null
  }
}

function diskSet(key, value) {
  const p = diskPath(key)
  if (!p) return
  try {
    fs.writeFileSync(p, JSON.stringify(value), 'utf8')
    pruneDisk()
  } catch (err) {
    console.warn('[aiCache] 磁盘写入失败:', err?.message || err)
  }
}

/** 磁盘清理：超过上限时删最旧的文件 */
let pruning = false
function pruneDisk() {
  if (pruning) return
  const dir = ensureDisk()
  if (!dir) return
  pruning = true
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
    if (files.length <= DISK_MAX) return
    const withTime = files
      .map((f) => {
        const p = path.join(dir, f)
        let t = 0
        try { t = fs.statSync(p).mtimeMs } catch { t = 0 }
        return { p, t }
      })
      .sort((a, b) => a.t - b.t)
    const remove = withTime.slice(0, withTime.length - DISK_MAX)
    for (const f of remove) {
      try { fs.unlinkSync(f.p) } catch { /* ignore */ }
    }
  } catch {
    /* ignore */
  } finally {
    pruning = false
  }
}

/**
 * 显式的缓存读写 API（用于需要「失败也要走降级」的场景）
 *
 * 与 withCache 的区别：这里不会包住调用本身，
 * 调用方自己控制 try/catch，失败时不会把错误吞掉。
 */
export function cacheLookup(spec) {
  if (DISABLED) return null
  const key = fingerprint(spec)
  const m = memGet(key)
  if (m) {
    console.log(`[aiCache] 命中（内存） ${spec.provider}/${spec.label} key=${key.slice(0, 12)}`)
    return { content: m.content, key }
  }
  const d = diskGet(key)
  if (d) {
    memSet(key, d)
    console.log(`[aiCache] 命中（磁盘） ${spec.provider}/${spec.label} key=${key.slice(0, 12)}`)
    return { content: d.content, key }
  }
  return null
}

export function cacheStore(spec, content) {
  if (DISABLED) return ''
  if (typeof content !== 'string' || !content.trim()) return ''
  const key = fingerprint(spec)
  const value = {
    content,
    ts: Date.now(),
    provider: spec.provider || '',
    label: spec.label || '',
  }
  memSet(key, value)
  diskSet(key, value)
  console.log(`[aiCache] 写入 ${spec.provider}/${spec.label} key=${key.slice(0, 12)}`)
  return key
}

/**
 * 带缓存执行一次 AI 调用
 *
 * @param {object} spec {provider, model, system, user, images, params}
 * @param {() => Promise<string>} fn 真正的调用
 * @returns {Promise<{content:string, cached:boolean, key:string}>}
 */
export async function withCache(spec, fn) {
  if (DISABLED) {
    const content = await fn()
    return { content, cached: false, key: '' }
  }

  const key = fingerprint(spec)

  // ① 内存
  const m = memGet(key)
  if (m) {
    console.log(`[aiCache] 命中（内存） ${spec.provider}/${spec.label} key=${key.slice(0, 12)}`)
    return { content: m.content, cached: true, key }
  }

  // ② 磁盘
  const d = diskGet(key)
  if (d) {
    memSet(key, d)
    console.log(`[aiCache] 命中（磁盘） ${spec.provider}/${spec.label} key=${key.slice(0, 12)}`)
    return { content: d.content, cached: true, key }
  }

  // ③ 真实调用
  const content = await fn()
  if (typeof content === 'string' && content.trim()) {
    const value = { content, ts: Date.now(), provider: spec.provider || '', label: spec.label || '' }
    memSet(key, value)
    diskSet(key, value)
    console.log(`[aiCache] 写入 ${spec.provider}/${spec.label} key=${key.slice(0, 12)}`)
  }
  return { content, cached: false, key }
}

/** 缓存统计（供接口展示） */
export function getCacheStats() {
  const dir = ensureDisk()
  let diskCount = 0
  try {
    diskCount = dir ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).length : 0
  } catch {
    diskCount = 0
  }
  return {
    disabled: DISABLED,
    ttlHours: TTL_MS / 3600_000,
    memoryEntries: mem.size,
    diskEntries: diskCount,
    dir: dir || '(不可用)',
  }
}

/** 清空缓存（调试/改 prompt 后用） */
export function clearCache() {
  mem.clear()
  const dir = ensureDisk()
  let n = 0
  try {
    if (dir) {
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        try { fs.unlinkSync(path.join(dir, f)); n++ } catch { /* ignore */ }
      }
    }
  } catch {
    /* ignore */
  }
  console.log(`[aiCache] 已清空：内存 ${mem.size} 条，磁盘 ${n} 个文件`)
  return n
}
