/**
 * Model Router & Orchestrator —— 多模型协同调度中枢
 *
 * 三条铁律（用户 2026-11-26 定）：
 *   1. 海量粗活（批量打标 / 基础解析 / 一句话摘要）→ DeepSeek / 豆包 API，低成本优先。
 *   2. 高难推理（新定义 / 立几复杂动点 / 导数压轴）→ 云端连续 2 次报错或输出格式不符，
 *      立刻把 Prompt 抛给 Workbuddy（主脑），由主脑亲自推导，不再第三次付费试错。
 *   3. 本地记忆（aiCache 精确指纹 + 题库相似题）命中 → 直接返回，零外部调用。
 *
 * 用法：
 *   import { route, setWorkbuddyHandler } from './agent/model-router.js'
 *   setWorkbuddyHandler(async ({ system, user, task }) => myReasoning(system, user)) // 进程内
 *   // 或设置 WORKBUDDY_BRIDGE_URL，走本地 HTTP 桥接；两者都没有则落 handoff/pending 等主脑领取
 *
 *   node agent/model-router.js --self-test   # 只测分类与路由决策，不调用任何 API
 *
 * ⚠️ 部署注意：本地根目录 agent/ 与服务器 /var/teacher-api/server/ 是两套目录，
 *    上线前需把本目录同步到 teacher-api/server/agent/，并把 import 路径改为 './server/...'。
 */
import dotenv from 'dotenv'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))

dotenv.config({ path: path.resolve(HERE, '..', '.env.local'), override: true })
dotenv.config({ path: path.resolve(HERE, '..', '.env') })
dotenv.config()

const { callDeepSeekAI } = await import('../server/deepseekClient.js')
const { callDoubaoAI } = await import('../server/doubaoClient.js')
const { cacheLookup, cacheStore, fingerprint } = await import('../server/aiCache.js')
const { repairJSON } = await import('../server/batch/jsonRepairEngine.js')
const { logAction } = await import('./agent-action-log.js')

const CHEAP_DEFAULT = process.env.ROUTER_CHEAP_PROVIDER || 'deepseek'   // deepseek | doubao
const HARD_MAX_ATTEMPTS = 2                                             // 连续两次失败即移交主脑
const SIM_THRESHOLD = Number(process.env.ROUTER_SIM_THRESHOLD || 0.86)

/** 廉价任务类型（关键词命中即走低成本 API） */
const CHEAP_TASKS = [
  'bulk-tag', 'batch-label', 'basic-parse', 'simple-solve', 'intent-generate',
  'ocr-clean', 'dedupe', 'summary', 'classify', 'format-normalize',
]
/** 高难任务：必须命中「题型特征」而不是只看 task 名 */
const HARD_PATTERNS = [
  /新定义|定义一种|定义新运算|牛顿列|不动点|稳定点/,
  /动点|二面角.*范围|法向量.*取值|翻折|折叠|轨迹.*范围/,
  /导数压轴|恒成立|极值点.*参数|零点.*证明|双变量|分离参数/,
  /压轴题|证明.*不等式|取值范围.*参数/,
]

export const ROUTER_RULES = Object.freeze({
  cheap: 'DeepSeek / 豆包 API（低成本，命中缓存则零成本）',
  hard: '云端最多 2 次；报错或格式不符即移交 Workbuddy 主脑',
  local: 'aiCache 精确指纹 / 题库相似题命中 → 直接返回',
  hardMaxAttempts: HARD_MAX_ATTEMPTS,
})

/** 分类：cheap | hard */
export function classifyTask(task = '', prompt = '') {
  const text = `${task} ${prompt}`
  const isHard = HARD_PATTERNS.some(re => re.test(text)) ||
    /(新定义|动点|导数压轴|workbuddy|hard)/i.test(String(task))
  return isHard ? 'hard' : 'cheap'
}

/** 默认校验：期望 JSON；调用方可传自定义 validate */
function defaultValidate(raw) {
  const j = repairJSON(String(raw || ''))
  if (j == null) throw new Error('输出不是合法 JSON')
  if (Array.isArray(j) && j.length === 0) throw new Error('JSON 数组为空')
  return j
}

/** ---------- 本地记忆层 ---------- */
function cacheSpec({ system, user, provider, model, options }) {
  return {
    provider: 'model-router', model: `${provider}:${model || 'default'}`,
    system, user, images: [],
    params: { maxTokens: options.maxTokens ?? 2048, temperature: options.temperature ?? 0.2 },
  }
}

function localCacheHit(spec) {
  const hit = cacheLookup(spec)
  return hit && hit.content ? hit : null
}

function norm(s) { return String(s || '').replace(/\s+/g, '').trim() }

function similarity(a, b) {
  const sa = norm(a), sb = norm(b)
  if (!sa || !sb) return 0
  if (sa.includes(sb) || sb.includes(sa)) return Math.min(sa.length, sb.length) / Math.max(sa.length, sb.length)
  const win = 8
  let hits = 0
  const steps = Math.max(1, Math.floor((sa.length - win) / 4) + 1)
  for (let i = 0; i + win <= sa.length; i += 4) if (sb.includes(sa.slice(i, i + win))) hits++
  return Math.min(1, hits / steps)
}

async function findSimilarInBank(userText, { threshold = SIM_THRESHOLD } = {}) {
  if (!process.env.PG_HOST && !process.env.DATABASE_URL) return null
  let pg
  try { pg = (await import('pg')).default } catch { return null }
  const pool = new pg.Pool({
    host: process.env.PG_HOST || '127.0.0.1',
    port: Number(process.env.PG_PORT) || 5432,
    database: process.env.PG_DATABASE || 'teacherapi',
    user: process.env.PG_USER || 'teacherapi',
    password: process.env.PG_PASSWORD || '',
    max: 2,
    connectionTimeoutMillis: 3000,
  })
  try {
    const seg = (norm(userText).match(/[\u4e00-\u9fa5a-zA-Z0-9]{8,}/g) || [])
      .sort((a, b) => b.length - a.length)[0]
    if (!seg) return null
    const kw = seg.slice(0, 40)
    const { rows } = await pool.query(
      `SELECT content, answer, analysis, knowledge_point, kp_code
         FROM teacher_question_bank
        WHERE content ILIKE $1 AND (answer IS NOT NULL OR analysis IS NOT NULL)
        LIMIT 20`, [`%${kw}%`])
    let best = null
    for (const r of rows) {
      const score = similarity(userText, r.content)
      if (score >= threshold && (!best || score > best.score)) {
        best = { score, ...r }
      }
    }
    return best
  } catch (e) {
    console.warn('[router] 题库相似检索跳过:', e?.message || e)
    return null
  } finally {
    await pool.end().catch(() => {})
  }
}

/** ---------- Workbuddy 主脑移交 ---------- */
let workbuddyHandler = null
export function setWorkbuddyHandler(fn) {
  if (typeof fn !== 'function') throw new TypeError('handler 必须是函数')
  workbuddyHandler = fn
}

async function handoffToWorkbuddy({ system, user, task, reason, attempts, errors }) {
  logAction({
    actor: 'model-router', action: 'workbuddy-handoff', decision: 'HANDOFF_TO_WORKBUDDY',
    reason, details: { task, attempts, errors: errors.slice(-3), promptChars: user.length }, level: 'WARN',
  })
  if (workbuddyHandler) {
    const answer = await workbuddyHandler({ system, user, task, reason, attempts })
    logAction({ actor: 'workbuddy', action: 'workbuddy-answer', decision: 'RESOLVED',
                reason: '主脑完成高难推理', details: { task, answerChars: String(answer).length } })
    return { text: String(answer), source: 'workbuddy', attempts, handoffReason: reason }
  }
  if (process.env.WORKBUDDY_BRIDGE_URL) {
    const r = await fetch(process.env.WORKBUDDY_BRIDGE_URL, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ system, user, task, reason, attempts }),
    })
    if (!r.ok) throw new Error(`Workbuddy 桥接失败 HTTP ${r.status}`)
    const j = await r.json()
    return { text: j.text || j.answer || '', source: 'workbuddy-bridge', attempts, handoffReason: reason }
  }
  // 无人值守：落盘为待领取工单，主脑下次上线直接读走
  const dir = path.resolve(HERE, 'handoff', 'pending')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${Date.now()}-${task || 'hard'}.json`)
  fs.writeFileSync(file, JSON.stringify({ system, user, task, reason, attempts, errors }, null, 2), 'utf-8')
  const err = new Error(`高难推理已移交 Workbuddy：${file}`)
  err.code = 'WORKBUDDY_HANDOFF_PENDING'
  err.handoffFile = file
  throw err
}

/** ---------- 云端调用 ---------- */
async function callCloud(provider, system, user, options = {}) {
  if (provider === 'doubao') return callDoubaoAI(system, user, options)
  return callDeepSeekAI(system, user, options)
}

/**
 * 主路由
 * @param {object} p
 * @param {string} p.task      任务类型（bulk-tag / solid-hard / deriv-hard ...）
 * @param {string} p.system    系统提示
 * @param {string} p.user      用户提示（题干）
 * @param {(raw:string)=>any} [p.validate] 输出校验；默认要求合法 JSON
 * @param {string} [p.provider] 强制廉价通道 provider
 * @returns {Promise<{text:string,data:any,source:string,provider?:string,attempts:number,fromCache?:boolean}>}
 */
export async function route({ task = '', system = '', user = '', validate = defaultValidate, provider } = {}) {
  const kind = classifyTask(task, user)
  const spec = cacheSpec({ system, user, provider: provider || CHEAP_DEFAULT, options: {} })

  // ③ 本地记忆：精确指纹（含同一 prompt 的重复请求）
  const hit = localCacheHit(spec)
  if (hit) {
    logAction({ actor: 'model-router', action: 'route', decision: 'LOCAL_CACHE',
                reason: 'aiCache 精确命中', details: { task, kind, key: fingerprint(spec).slice(0, 12) } })
    const data = validate(hit.content)
    return { text: hit.content, data, source: 'local-cache', attempts: 0, fromCache: true }
  }

  // ③ 本地记忆：题库相似题（只在高难任务才值得查，粗活直接省钱走 API）
  if (kind === 'hard') {
    const sim = await findSimilarInBank(user)
    if (sim) {
      const text = String(sim.answer || sim.analysis || '')
      logAction({ actor: 'model-router', action: 'route', decision: 'BANK_SIMILAR',
                  reason: '题库相似题命中，复用已有解析',
                  details: { task, score: Number(sim.score.toFixed(3)), kp_code: sim.kp_code } })
      return { text, data: sim, source: 'bank-similar', attempts: 0, fromCache: true, score: sim.score }
    }
  }

  // ② 高难推理：最多两次，失败/格式不符即移交主脑
  if (kind === 'hard') {
    const errors = []
    const primary = provider || CHEAP_DEFAULT
    for (let i = 1; i <= HARD_MAX_ATTEMPTS; i++) {
      try {
        const raw = await callCloud(primary, system, user, {
          maxTokens: 3000, temperature: 0.1, label: `Hard-${primary}#${i}`,
        })
        const data = validate(raw)     // 格式不符也计为一次失败
        cacheStore(spec, raw)
        logAction({ actor: 'model-router', action: 'route', decision: 'CLOUD_HARD_OK',
                    reason: `高难任务第 ${i} 次云端成功`, details: { task, provider: primary, attempt: i } })
        return { text: raw, data, source: primary, attempts: i }
      } catch (e) {
        errors.push(String(e?.message || e))
      }
    }
    return handoffToWorkbuddy({ system, user, task,
      reason: `云端连续 ${HARD_MAX_ATTEMPTS} 次报错或输出格式不符`, attempts: HARD_MAX_ATTEMPTS, errors })
  }

  // ① 海量粗活：低价通道；失败则切备用通道，仍失败才抛错（不移交主脑，避免浪费主脑算力）
  const order = provider ? [provider] : [CHEAP_DEFAULT, CHEAP_DEFAULT === 'deepseek' ? 'doubao' : 'deepseek']
  const errors = []
  for (const p of order) {
    try {
      const raw = await callCloud(p, system, user, {
        maxTokens: 1800, temperature: 0.2, label: `Bulk-${p}`,
      })
      const data = validate(raw)
      cacheStore(spec, raw)
      logAction({ actor: 'model-router', action: 'route', decision: 'CLOUD_CHEAP_OK',
                  reason: '粗活走低成本通道', details: { task, provider: p } })
      return { text: raw, data, source: p, attempts: 1 }
    } catch (e) {
      errors.push(`${p}: ${e?.message || e}`)
    }
  }
  const err = new Error(`粗活通道全部失败：${errors.slice(-2).join(' | ')}`)
  err.code = 'CHEAP_PROVIDERS_FAILED'
  logAction({ actor: 'model-router', action: 'route', decision: 'FAILED', reason: err.message,
              details: { task, errors }, level: 'ERROR' })
  throw err
}

/** 自测：只打印决策，不发任何 API 请求 */
function selfTest() {
  const cases = [
    ['bulk-tag', '给 3000 道题打知识点标签'],
    ['basic-parse', '把试卷拆成题目并输出 JSON'],
    ['solid-hard', '在正方体中，动点 P 满足……求二面角的取值范围'],
    ['deriv-hard', '设 f(x)=x ln x，若 F(x)≥bx-1 恒成立，求 b 的范围'],
    ['newdef-hard', '定义一种运算 ⊗=|a||b|sinθ，求最小值'],
  ]
  console.log('[router] 规则：', ROUTER_RULES)
  for (const [task, prompt] of cases) {
    console.log(`  ${task.padEnd(14)} → ${classifyTask(task, prompt)}`)
  }
  console.log('[self-test] OK（未调用任何外部 API）')
}

if (process.argv.includes('--self-test')) selfTest()
