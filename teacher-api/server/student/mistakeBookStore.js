/**
 * 学生错题本存储层
 *
 * 数据源：paperAnalysisService Step1 单卷诊断校验通过后的逐题数据。
 * 写入原则（来自 P0 需求）：
 *   1. 以服务端 service_role 绕过 RLS（与 photo search history 同范式）
 *   2. DB 不可用 / 未配置时静默降级，绝不卡死试卷分析主链路
 *   3. 按 dedupe_key upsert：同一学生同一卷同一题重复分析时覆盖更新，不堆叠
 */
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '../supabaseAdmin.js'

const TABLE = 'student_mistake_book'

function nowIso() {
  return new Date().toISOString()
}

/** 构造去重键：试卷名 | 考试日期 | 题号 */
function buildDedupeKey(examName, examDate, questionNo) {
  return `${examName || '未命名试卷'}|${examDate || ''}|${questionNo || ''}`
}

/**
 * 批量写入错题（upsert）。
 * @param {string} userId 学生 user_id
 * @param {object} paper { examName, examDate, subject, grade }
 * @param {Array} wrongRows 来自 engine 的错题 rows（correct=false）
 * @param {Object<string,string>} stems 题号 → 题干文本（上游 questions[].stem）
 * @returns {Promise<number>} 实际写入条数（失败返回 0，不影响主链路）
 */
export async function saveMistakesFromAnalysis(userId, paper, wrongRows, stems = {}) {
  if (!userId || !Array.isArray(wrongRows) || wrongRows.length === 0) return 0
  if (!isSupabaseAdminConfigured()) {
    console.warn('[mistakeBook] Supabase admin 未配置，跳过错题写入（不影响分析）')
    return 0
  }

  const rows = wrongRows.map((q) => {
    const no = String(q.no ?? '')
    // ★ 题干透传：优先用上游 questions[].stem；缺失时 fallback，绝不 undefined 入库
    const stem = stems[no] || stems[String(Number(no))] || '题干缺失'
    const fullScore = Number(q.fullScore ?? 0)
    const score = Number(q.score ?? 0)
    return {
      user_id: String(userId),
      exam_name: paper.examName || '未命名试卷',
      exam_date: paper.examDate || '',
      subject: paper.subject || '数学',
      grade: paper.grade || '',
      question_no: no,
      question_type: q.qtype || '',
      stem,
      stem_image_url: q.stemImageUrl || null,
      standard_answer: String(q.standardAnswer ?? ''),
      student_answer: String(q.studentAnswer ?? ''),
      error_type: q.errorType || '',
      error_type_name: q.errorTypeName || '',
      error_reason: q.deepReason || q.errorTypeName || '',
      knowledge_point: q.knowledgePoint || '',
      topic: q.topic || '',
      full_score: fullScore,
      score,
      lost_score: Math.max(0, fullScore - score),
      dedupe_key: buildDedupeKey(paper.examName, paper.examDate, no),
      updated_at: nowIso(),
    }
  })

  try {
    const admin = getSupabaseAdmin()
    // DB 上的唯一约束是 (user_id, dedupe_key)，单独写 dedupe_key 会报
    // "there is no unique or exclusion constraint matching the ON CONFLICT specification"
    const { error } = await admin.from(TABLE).upsert(rows, { onConflict: 'user_id,dedupe_key' })
    if (error) {
      console.warn('[mistakeBook] 错题写入失败（不影响分析）:', error.message)
      return 0
    }
    console.log(`[mistakeBook] 已写入 ${rows.length} 道错题 (user=${userId}, 卷=${paper.examName})`)
    return rows.length
  } catch (err) {
    console.warn('[mistakeBook] 错题写入异常（不影响分析）:', err?.message)
    return 0
  }
}

/**
 * 查询学生错题列表（按更新时间倒序）。
 * @returns {Promise<Array>} DB 不可用时返回空数组
 */
export async function listMistakes(userId, { subject = '', limit = 200, knowledgePoint = '' } = {}) {
  if (!userId) return []
  if (!isSupabaseAdminConfigured()) return []

  try {
    const admin = getSupabaseAdmin()
    let query = admin
      .from(TABLE)
      .select('*')
      .eq('user_id', String(userId))
      .order('updated_at', { ascending: false })
      .limit(Math.min(Math.max(Number(limit) || 200, 1), 1000))
    if (subject) query = query.eq('subject', subject)
    if (knowledgePoint) query = query.eq('knowledge_point', knowledgePoint)

    const { data, error } = await query
    if (error) throw new Error(error.message)
    return data ?? []
  } catch (err) {
    console.warn('[mistakeBook] 错题查询失败:', err?.message)
    return []
  }
}

/**
 * 按 id 取单条错题（同时校验归属，防止越权读他人错题）。
 * @returns {Promise<object|null>}
 */
export async function getMistakeById(userId, id) {
  if (!userId || !id) return null
  if (!isSupabaseAdminConfigured()) return null
  try {
    const admin = getSupabaseAdmin()
    const { data, error } = await admin
      .from(TABLE)
      .select('*')
      .eq('id', String(id))
      .eq('user_id', String(userId))
      .maybeSingle()
    if (error) throw new Error(error.message)
    return data ?? null
  } catch (err) {
    console.warn('[mistakeBook] 单条错题查询失败:', err?.message)
    return null
  }
}

/**
 * 记录一次变式练习结果；答对则标记为「已掌握」（mastered_at 置为当前时间）。
 * @param {boolean} correct 本次变式是否答对
 * @returns {Promise<{ok:boolean, item?:object, reason?:string}>}
 */
export async function markMistakeMastered(userId, id, { correct = true } = {}) {
  if (!userId || !id) return { ok: false, reason: '缺少参数' }
  if (!isSupabaseAdminConfigured()) return { ok: false, reason: '数据库未配置' }
  try {
    const admin = getSupabaseAdmin()
    const patch = {
      variant_practiced_at: nowIso(),
      variant_correct: !!correct,
      updated_at: nowIso(),
    }
    if (correct) patch.mastered_at = nowIso()

    const { data, error } = await admin
      .from(TABLE)
      .update(patch)
      .eq('id', String(id))
      .eq('user_id', String(userId))
      .select('*')
      .maybeSingle()
    if (error) throw new Error(error.message)
    return { ok: true, item: data }
  } catch (err) {
    console.warn('[mistakeBook] 标记掌握失败:', err?.message)
    return { ok: false, reason: err?.message || '标记失败' }
  }
}
