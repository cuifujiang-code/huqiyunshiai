/**
 * memoryBank.js —— 终身学习记忆库（pgvector）
 * ------------------------------------------------------------------
 * 每次成功解决一个难题，把「题目指纹 + 成功参数」封装成记忆并写入向量库。
 * 下次遇到同类难题，先按向量相似度检索历史成功参数，直接复用/作为起点。
 *
 * 向量说明（诚实标注）：
 *   生产环境未开通豆包 embedding 接口，此处使用「确定性 n-gram 哈希向量」
 *   （中文 2-gram + 英文/数字 token，hash 到 512 维并 L2 归一化）。
 *   它不是语义 embedding，但在几何题场景下（题干用词高度相似）召回足够可靠；
 *   pgvector 真实存储与检索，未伪造向量能力。
 */
import pg from 'pg'

const { Pool } = pg
let pool = null
function getPool() {
  if (!pool) {
    pool = new Pool({
      host: process.env.PG_HOST || '127.0.0.1',
      port: Number(process.env.PG_PORT) || 5432,
      database: process.env.PG_DATABASE || 'teacherapi',
      user: process.env.PG_USER || 'teacherapi',
      password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
      max: 3,
    })
  }
  return pool
}

const DIM = 512

function fnv1a(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/** 确定性 n-gram 向量（L2 归一化） */
export function embedText(text) {
  const v = new Float64Array(DIM)
  const s = String(text || '').toLowerCase()
  const cjk = s.replace(/[^\u4e00-\u9fa5a-z0-9]+/g, '')
  // 中文 2-gram
  for (let i = 0; i + 1 < cjk.length; i++) {
    const g = cjk.slice(i, i + 2)
    v[fnv1a(g) % DIM] += 1
  }
  // 英文/数字 token（含公式变量）
  for (const tok of s.split(/[^a-z0-9]+/)) {
    if (tok.length >= 2) v[fnv1a(tok) % DIM] += 1.5
  }
  let norm = 0
  for (const x of v) norm += x * x
  norm = Math.sqrt(norm) || 1
  return Array.from(v, (x) => x / norm)
}

function toVectorLiteral(vec) {
  return `[${vec.map((x) => x.toFixed(6)).join(',')}]`
}

/** 题目指纹：去 HTML、去公式噪声、压空白 */
export function problemSignature(text) {
  return String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9=+\-*/^<>()]/g, '')
    .replace(/\s+/g, '')
    .slice(0, 600)
}

// ---------------------------------------------------------------------------
// ★ 记忆复用前的确定性复核（2026-12-04 P0）
// 向量相似度只说明“题干用词像”，不能证明拓扑一致。
// 若记忆里的几何约束含有题干根本没出现的点（例如题干只有 A/C/D，记忆里有 B），
// 直接丢弃该记忆，防止张冠李戴把图带偏。
// ---------------------------------------------------------------------------
const LETTER_RE = /(?<![A-Za-z0-9])([A-Z])(?![A-Za-z])/g

/** 提取题干中出现的大写点名字母（A1/A' 归一为 A） */
export function extractStemPointNames(stem) {
  const set = new Set()
  for (const m of String(stem || '').matchAll(LETTER_RE)) set.add(m[1])
  return set
}

function baseName(n) {
  const m = String(n || '').match(/[A-Za-z]/)
  return m ? m[0].toUpperCase() : ''
}

/** 收集记忆参数里用到的所有点名 */
export function collectMemoryPoints(params = {}) {
  const out = new Set()
  const add = (n) => { const b = baseName(n); if (b) out.add(b) }
  const walk = (obj, depth = 0) => {
    if (!obj || depth > 3) return
    if (Array.isArray(obj)) { for (const x of obj) { if (typeof x === 'string') add(x); else walk(x, depth + 1) } return }
    if (typeof obj !== 'object') return
    for (const [k, v] of Object.entries(obj)) {
      if (['vertices', 'points', 'extraPoints', 'moving_labels'].includes(k) && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const name of Object.keys(v)) add(name)
      }
      if (k === 'hinge' || k === 'moving_points' || k === 'fixed' || k === 'moving' || k === 'edge') walk(v, depth + 1)
      if (k === 'faces') walk(v, depth + 1)
    }
  }
  walk(params?.constraints || {})
  walk(params?.spec || {})
  return out
}

/**
 * @returns {{ok:boolean, reason:string, missing?:string[]}}
 */
export function guardMemoryParams({ stem, params }) {
  const stemPts = extractStemPointNames(stem)
  if (stemPts.size < 3) return { ok: true, reason: '题干点名字母不足，跳过复核' }
  const used = collectMemoryPoints(params)
  if (!used.size) return { ok: true, reason: '记忆未包含点名' }
  const missing = [...used].filter((n) => !stemPts.has(n))
  if (missing.length) return { ok: false, reason: `记忆含题干未出现的点：${missing.join('、')}` }
  return { ok: true, reason: '点集一致' }
}

/**
 * 检索相似记忆
 * @param {{taskType:string, text:string, limit?:number, minSimilarity?:number}} opts
 */
export async function recallMemory({ taskType, text, limit = 3, minSimilarity = 0.55 }) {
  try {
    const vec = embedText(text)
    const r = await getPool().query(
      `SELECT id, problem_signature, solution_params, quality_score, reuse_count,
              1 - (embedding <=> $1::vector) AS similarity
         FROM agent_memory
        WHERE task_type = $2 AND embedding IS NOT NULL
        ORDER BY embedding <=> $1::vector
        LIMIT $3`,
      [toVectorLiteral(vec), taskType, limit],
    )
    return r.rows.filter((row) => Number(row.similarity) >= minSimilarity).map((row) => ({
      id: row.id,
      signature: row.problem_signature,
      params: row.solution_params,
      quality: Number(row.quality_score),
      reuseCount: row.reuse_count,
      similarity: Number(Number(row.similarity).toFixed(4)),
    }))
  } catch (e) {
    // 记忆库不可用不能阻断主链
    return []
  }
}

/**
 * 沉淀成功经验
 * @param {{taskType:string, problemText:string, params:object, qualityScore?:number}} input
 */
export async function saveMemory({ taskType, problemText, params = {}, qualityScore = 1.0 }) {
  try {
    const sig = problemSignature(problemText)
    if (!sig) return null
    const vec = embedText(problemText)
    // ★ 唯一索引 (task_type, problem_signature) + UPSERT：
    //   同一道题反复成功不再插入重复行，改为更新为最新成功参数，避免记忆库膨胀与“旧参数复活”。
    const r = await getPool().query(
      `INSERT INTO agent_memory (task_type, problem_signature, problem_text, solution_params, quality_score, embedding)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6::vector)
       ON CONFLICT (task_type, problem_signature) DO UPDATE
         SET problem_text = EXCLUDED.problem_text,
             solution_params = EXCLUDED.solution_params,
             quality_score = GREATEST(agent_memory.quality_score, EXCLUDED.quality_score),
             embedding = EXCLUDED.embedding,
             updated_at = now()
       RETURNING id`,
      [taskType, sig, String(problemText || '').slice(0, 2000), JSON.stringify(params), qualityScore, toVectorLiteral(vec)],
    )
    return r.rows[0]?.id || null
  } catch { return null }
}

/** 命中即累加复用次数（用于统计「记忆救了系统多少次」） */
export async function bumpReuse(id) {
  try { await getPool().query('UPDATE agent_memory SET reuse_count = reuse_count + 1, updated_at = now() WHERE id = $1', [id]) } catch { /* ignore */ }
}

/** 记忆库概览（供看板） */
export async function memoryStats() {
  try {
    const r = await getPool().query(
      `SELECT task_type, count(*)::int AS total, coalesce(sum(reuse_count),0)::int AS reused
         FROM agent_memory GROUP BY task_type`,
    )
    const total = r.rows.reduce((s, x) => s + Number(x.total), 0)
    const reused = r.rows.reduce((s, x) => s + Number(x.reused), 0)
    return { total, reused, byType: r.rows }
  } catch { return { total: 0, reused: 0, byType: [] } }
}

export default { embedText, problemSignature, extractStemPointNames, collectMemoryPoints, guardMemoryParams, recallMemory, saveMemory, bumpReuse, memoryStats }
