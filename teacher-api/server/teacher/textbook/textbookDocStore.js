/**
 * textbook_docs 表 CRUD（服务端 service-role / 本地 PG 兼容层）
 *
 * 注意：本地 supabaseLocal.js 的 PostgrestBuilder 不支持 .in()/.upsert()，
 * 这里只用 select / insert / update / eq / maybeSingle 等稳定方法。
 * JSONB 字段传字符串交给 PG 隐式转换，双端（本地 PG / Supabase）都兼容。
 */

const TABLE = 'textbook_docs'

// ── 测试模式内存后端（TEXTBOOK_TEST_MODE=1 时启用，生产不受影响）──
const _memStore = new Map()
export function __testSeed(taskId, row) { _memStore.set(String(taskId), row || {}) }
export function __testClear() { _memStore.clear() }
const _isTest = () => process.env.TEXTBOOK_TEST_MODE === '1'

/**
 * 后端动态解析：
 *   - 线上 DB_BACKEND=local → supabaseLocal.js（本地 PG teacherapi 库，与线上实际一致）
 *   - 否则 → supabaseAdmin.js（真实 Supabase）
 * 不能直接 import 写死，否则线上会写错库。
 */
let _backendPromise = null
function resolveBackend() {
  if (!_backendPromise) {
    _backendPromise = (async () => {
      if (process.env.DB_BACKEND === 'local') {
        try {
          return await import('../../supabaseLocal.js')
        } catch (e) {
          console.warn('[textbookDocStore] 本地 PG 兼容层加载失败，回退 Supabase:', e?.message)
        }
      }
      return await import('../../supabaseAdmin.js')
    })()
  }
  return _backendPromise
}

async function dbReady() {
  const m = await resolveBackend()
  return m.isSupabaseAdminConfigured() ? m : null
}

function nowIso() {
  return new Date().toISOString()
}

/** 把 JS 对象安全转成可写入 JSONB 的字符串 */
function jsonField(v) {
  if (v === undefined || v === null) return null
  return typeof v === 'string' ? v : JSON.stringify(v)
}

/** 创建/覆盖一条任务记录（用 task_id 唯一键，先查后插/更新） */
export async function upsertDoc(taskId, fields, { teacherId = '' } = {}) {
  if (_isTest()) {
    const key = String(taskId)
    const prev = _memStore.get(key) || { task_id: key, teacher_id: String(teacherId) }
    const merged = { ...prev, ...fields }
    if (fields.doc !== undefined) merged.doc = typeof fields.doc === 'string' ? JSON.parse(fields.doc) : fields.doc
    if (fields.layout !== undefined) merged.layout = typeof fields.layout === 'string' ? JSON.parse(fields.layout) : fields.layout
    _memStore.set(key, merged)
    return { ok: true, action: prev.id ? 'update' : 'insert' }
  }
  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  const patch = { ...fields, updated_at: nowIso() }
  if (patch.doc !== undefined) patch.doc = jsonField(patch.doc)
  if (patch.layout !== undefined) patch.layout = jsonField(patch.layout)

  try {
    const existing = await admin.from(TABLE).select('id').eq('task_id', String(taskId)).maybeSingle()
    if (existing.data) {
      const { error } = await admin.from(TABLE).update(patch).eq('task_id', String(taskId))
      if (error) return { ok: false, reason: error.message }
      return { ok: true, action: 'update' }
    }
    const row = {
      task_id: String(taskId),
      teacher_id: String(teacherId),
      ...patch,
      created_at: nowIso(),
    }
    const { error } = await admin.from(TABLE).insert(row)
    if (error) return { ok: false, reason: error.message }
    return { ok: true, action: 'insert' }
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) }
  }
}

/** 仅更新进度字段（高频调用，字段精简） */
export async function updateProgress(taskId, { status, stage, progress, message, error } = {}) {
  const patch = { updated_at: nowIso() }
  if (status !== undefined) patch.status = status
  if (stage !== undefined) patch.stage = stage
  if (progress !== undefined) patch.progress = progress
  if (message !== undefined) patch.message = message
  if (error !== undefined) patch.error = error
  return upsertDoc(taskId, patch)
}

/** 按 taskId 读取完整记录（解析 JSONB 字段为对象） */
export async function getDocByTaskId(taskId) {
  if (_isTest()) return _memStore.get(String(taskId)) || null
  const m = await dbReady()
  if (!m) return null
  try {
    const admin = m.getSupabaseAdmin()
    const { data, error } = await admin.from(TABLE).select('*').eq('task_id', String(taskId)).maybeSingle()
    if (error || !data) return null
    return parseRow(data)
  } catch {
    return null
  }
}

/** 读取后解析 JSONB 字符串为对象 */
function parseRow(row) {
  const out = { ...row }
  for (const key of ['doc', 'layout']) {
    if (typeof out[key] === 'string') {
      try { out[key] = JSON.parse(out[key]) } catch { /* 保留原字符串 */ }
    }
  }
  return out
}

/**
 * 修订题目答案/解析（人工核对后写回 doc 的 exercises / 例题 question）
 * @param {string} taskId
 * @param {string} questionId  题 id（ex_xxx / q_ex_xxx）
 * @param {{answer?: string, analysis?: string}} patch
 */
export async function reviseQuestionAnswer(taskId, questionId, patch) {
  const row = await getDocByTaskId(taskId)
  if (!row?.doc) return { ok: false, reason: '书稿不存在或尚未生成' }
  const doc = row.doc
  let found = false
  const apply = (q) => {
    if (!q || q.id !== questionId) return
    found = true
    if (patch.answer !== undefined) {
      q.answer = patch.answer
      q.missingAnswer = !String(patch.answer || '').trim()
    }
    if (patch.analysis !== undefined) q.analysis = patch.analysis
    if (patch.needsReview !== undefined) q.needsReview = patch.needsReview
  }
  for (const ex of doc.exercises || []) apply(ex)
  for (const ch of doc.chapters || []) {
    for (const sec of ch.sections || []) {
      for (const tp of sec.topics || []) {
        for (const b of tp.blocks || []) {
          if (b.type === 'example') apply(b.question)
        }
        for (const child of tp.children || []) {
          for (const b of child.blocks || []) {
            if (b.type === 'example') apply(b.question)
          }
        }
      }
    }
  }
  if (!found) return { ok: false, reason: '找不到该题（questionId 不匹配）' }

  // 重算 Markdown（保持导出内容同步）
  let markdown = row.markdown || ''
  try {
    const { docToFullMarkdown, docToLayout } = await import('./docToMarkdown.js')
    markdown = docToFullMarkdown(doc, { withExerciseAnswers: true })
    await upsertDoc(taskId, { doc, markdown, layout: docToLayout(doc) }, { teacherId: row.teacher_id })
  } catch (err) {
    // 重算失败不影响答案写回
    await upsertDoc(taskId, { doc }, { teacherId: row.teacher_id })
  }
  return { ok: true, doc, markdown }
}

/** 列出某教师最近的书稿 */
export async function listDocs(teacherId, limit = 30) {
  if (_isTest()) return [..._memStore.values()].slice(0, limit)
  const m = await dbReady()
  if (!m) return []
  try {
    const admin = m.getSupabaseAdmin()
    const qb = admin.from(TABLE).select('*')
    if (teacherId) qb.eq('teacher_id', String(teacherId))
    const { data, error } = await qb.order('created_at', { ascending: false }).limit(limit)
    if (error || !data) return []
    return data.map(parseRow)
  } catch {
    return []
  }
}
