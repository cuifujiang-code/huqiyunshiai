/**
 * 教辅书分发闭环 store（发布 / 领取 / 列表 / 详情 / 作答判题 / 错题归集）
 *
 * 表：student_assignments（037 迁移）+ textbook_docs（036 迁移）+ student_mistake_book（032/035）
 * 双后端：DB_BACKEND=local → 本地 PG（supabaseLocal.js，线上实际），否则 Supabase 云端。
 * 兼容层不支持 .in()/.upsert()：一律先 select 再 insert/update；JSONB 传字符串。
 */

const ASSIGN_TABLE = 'student_assignments'
const DOC_TABLE = 'textbook_docs'
const MISTAKE_TABLE = 'student_mistake_book'

// ── 测试模式（TEXTBOOK_TEST_MODE=1，内存后端，生产不受影响）──
const _mem = { assignments: [], mistakes: [] }
export function __testReset() { _mem.assignments = []; _mem.mistakes = [] }
const _isTest = () => process.env.TEXTBOOK_TEST_MODE === '1'

let _backendPromise = null
function resolveBackend() {
  if (!_backendPromise) {
    _backendPromise = (async () => {
      if (process.env.DB_BACKEND === 'local') {
        try { return await import('../../supabaseLocal.js') }
        catch (e) { console.warn('[assignmentStore] 本地 PG 加载失败，回退 Supabase:', e?.message) }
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

const nowIso = () => new Date().toISOString()
const s = (v) => String(v ?? '').trim()

/** 生成人类易读的分享码：去混淆字符，8 位 */
export function generateShareCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let i = 0; i < 8; i++) out += chars[Math.floor(Math.random() * chars.length)]
  return out
}

/** jsonb 字段安全序列化 */
function jf(v) {
  if (v === undefined || v === null) return null
  return typeof v === 'string' ? v : JSON.stringify(v)
}
function parseDoc(row) {
  const out = { ...row }
  if (typeof out.doc === 'string') { try { out.doc = JSON.parse(out.doc) } catch { /* ignore */ } }
  return out
}

// ══════════════ 教师发布 ══════════════

/**
 * 发布讲义：校验书稿存在且已生成 → 生成/复用 share_code →
 *   写 textbook_docs.publish_status/published_at/share_code +
 *   插/更新 student_assignments 模板行（student_id=''）
 */
export async function publishDoc({ taskId, teacherId, className = '', classId = '', classStudentIds = [] }) {
  taskId = s(taskId); teacherId = s(teacherId); className = s(className); classId = s(classId)
  if (!taskId || !teacherId) return { ok: false, reason: '缺少 taskId 或 teacherId' }

  if (_isTest()) {
    let row = _mem.assignments.find(a => a.task_id === taskId && a.student_id === '')
    if (!row) {
      let title = '', subject = '数学', grade = ''
      try {
        const docMod = await import('./textbookDocStore.js')
        const d = await docMod.getDocByTaskId(taskId)
        title = d?.title || ''; subject = d?.subject || '数学'; grade = d?.grade || ''
      } catch { /* ignore */ }
      row = { task_id: taskId, teacher_id: teacherId, student_id: '', share_code: generateShareCode(), class_id: classId, class_name: className, title, subject, grade, status: 'active' }
      _mem.assignments.push(row)
    } else { row.class_name = className; row.status = 'active' }
    let classCreated = 0
    if (classId) {
      const mr = await materializeForClass({ taskId, teacherId, classId, studentIds: classStudentIds, className, title: row.title, subject: row.subject, grade: row.grade, shareCode: row.share_code })
      classCreated = mr.created || 0
    }
    return { ok: true, shareCode: row.share_code, publishedAt: nowIso(), title: row.title, classCreated }
  }

  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  try {
    const { data: doc, error: e1 } = await admin.from(DOC_TABLE).select('*').eq('task_id', taskId).maybeSingle()
    if (e1 || !doc) return { ok: false, reason: '书稿不存在' }
    if (doc.status !== 'success') return { ok: false, reason: '书稿尚未生成完成' }

    // 已发布则复用原 share_code（幂等）
    let shareCode = s(doc.share_code)
    if (!shareCode || doc.publish_status !== 'published') shareCode = generateShareCode()
    const publishedAt = nowIso()

    // 更新书稿发布状态
    const { error: e2 } = await admin.from(DOC_TABLE).update({
      publish_status: 'published', published_at: publishedAt, share_code: shareCode, updated_at: publishedAt,
    }).eq('task_id', taskId)
    if (e2) return { ok: false, reason: e2.message }

    // 模板行（student_id=''）
    const { data: existing, error: e3 } = await admin.from(ASSIGN_TABLE)
      .select('id').eq('task_id', taskId).eq('student_id', '').maybeSingle()
    if (e3) return { ok: false, reason: e3.message }
    const template = {
      task_id: taskId, teacher_id: teacherId, student_id: '', share_code: shareCode,
      class_name: className, title: s(doc.title) || '教辅讲义', subject: s(doc.subject) || '数学',
      grade: s(doc.grade), status: 'active', updated_at: publishedAt,
    }
    // maybeSingle 已解构：existing 即 row（首次发布为 null），不能再用 existing.data
    if (existing) {
      const { error } = await admin.from(ASSIGN_TABLE).update(template).eq('id', existing.id)
      if (error) return { ok: false, reason: error.message }
    } else {
      const { error } = await admin.from(ASSIGN_TABLE).insert({ ...template, created_at: publishedAt })
      if (error) return { ok: false, reason: error.message }
    }
    // 模板行也带 class_id（班级定向时），供入班学生补插历史讲义识别
    if (classId) {
      await admin.from(ASSIGN_TABLE).update({ class_id: classId }).eq('task_id', taskId).eq('student_id', '')
    }
    // 班级定向分发：为全班成员物化领取行
    let classCreated = 0
    if (classId) {
      const mr = await materializeForClass({
        taskId, teacherId, classId, studentIds: classStudentIds, className,
        title: template.title, subject: template.subject, grade: template.grade, shareCode,
      })
      classCreated = mr.created || 0
    }
    return { ok: true, shareCode, publishedAt, title: template.title, classCreated }
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) }
  }
}

// ══════════════ 班级定向分发的物化领取行（038）══════════════

/**
 * 为单个学生物化一条讲义领取行（幂等：UNIQUE(task_id, student_id)）。
 * classId 非空表示班级定向分发；空串表示公开分享码。
 */
export async function materializeForStudent({ taskId, studentId, teacherId = '', classId = '', title = '', subject = '数学', grade = '', shareCode = '' }) {
  taskId = s(taskId); studentId = s(studentId)
  if (!taskId || !studentId) return { ok: false, reason: '缺少 taskId 或 studentId' }

  if (_isTest()) {
    const exist = _mem.assignments.find(a => a.task_id === taskId && a.student_id === studentId)
    if (exist) return { ok: true, created: false }
    _mem.assignments.push({ task_id: taskId, teacher_id: teacherId, student_id: studentId, class_id: classId, share_code: shareCode, title, subject, grade, status: 'active' })
    return { ok: true, created: true }
  }

  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  try {
    const { data: exist } = await admin.from(ASSIGN_TABLE).select('id')
      .eq('task_id', taskId).eq('student_id', studentId).maybeSingle()
    if (exist) return { ok: true, created: false }
    const now = nowIso()
    const { error } = await admin.from(ASSIGN_TABLE).insert({
      task_id: taskId, teacher_id: teacherId, student_id: studentId, class_id: classId,
      share_code: shareCode, title, subject, grade, status: 'active',
      created_at: now, updated_at: now,
    })
    if (error) return { ok: false, reason: error.message }
    return { ok: true, created: true }
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) }
  }
}

/**
 * 发布给班级：为全班成员物化领取行（逐个，兼容层无批量/upsert）。
 * 同时插一条 class_id 标记的模板行（student_id=''），供入班学生补插历史时识别。
 */
export async function materializeForClass({ taskId, teacherId, classId, studentIds, className = '', title = '', subject = '数学', grade = '', shareCode = '' }) {
  const ids = Array.isArray(studentIds) ? [...new Set(studentIds.map(s).filter(Boolean))] : []
  let created = 0
  // 模板行（class_id 标记）— 用 materialize 的空学生版：直接手动插
  if (_isTest()) {
    if (!_mem.assignments.some(a => a.task_id === taskId && a.student_id === '' && a.class_id === classId)) {
      _mem.assignments.push({ task_id: taskId, teacher_id: teacherId, student_id: '', class_id: classId, share_code: shareCode, class_name: className, title, subject, grade, status: 'active' })
    }
  } else {
    const m = await dbReady()
    if (m) {
      try {
        const admin = m.getSupabaseAdmin()
        const { data: tpl } = await admin.from(ASSIGN_TABLE).select('id')
          .eq('task_id', taskId).eq('student_id', '').eq('class_id', classId).maybeSingle()
        if (!tpl) {
          const now = nowIso()
          await admin.from(ASSIGN_TABLE).insert({
            task_id: taskId, teacher_id: teacherId, student_id: '', class_id: classId,
            share_code: shareCode, class_name: className, title, subject, grade, status: 'active',
            created_at: now, updated_at: now,
          })
        }
      } catch { /* 模板行失败不阻断学生领取 */ }
    }
  }
  for (const sid of ids) {
    const r = await materializeForStudent({ taskId, studentId: sid, teacherId, classId, title, subject, grade, shareCode })
    if (r.ok && r.created) created++
  }
  return { ok: true, created, total: ids.length }
}

/**
 * 学生入班后补插该班历史已发布讲义：
 * 查所有 class_id=classId 且 student_id='' 的模板行，逐个为该生物化。
 */
export async function materializeClassHistory({ classId, studentId }) {
  classId = s(classId); studentId = s(studentId)
  if (!classId || !studentId) return { ok: false, reason: '缺少 classId 或 studentId', created: 0 }
  let templates = []
  if (_isTest()) {
    templates = _mem.assignments.filter(a => a.class_id === classId && a.student_id === '')
  } else {
    const m = await dbReady()
    if (!m) return { ok: false, reason: 'DB not configured', created: 0 }
    try {
      const { data } = await m.getSupabaseAdmin().from(ASSIGN_TABLE).select('*')
        .eq('class_id', classId).eq('student_id', '').limit(500)
      templates = data || []
    } catch (err) { return { ok: false, reason: err?.message, created: 0 } }
  }
  let created = 0
  for (const t of templates) {
    const r = await materializeForStudent({
      taskId: t.task_id, studentId, teacherId: t.teacher_id, classId,
      title: t.title, subject: t.subject, grade: t.grade, shareCode: t.share_code,
    })
    if (r.ok && r.created) created++
  }
  return { ok: true, created, total: templates.length }
}

// ══════════════ 学生领取 / 列表 / 详情 ══════════════

/** 按分享码找讲义元信息（模板行 + 书稿），供领取页展示 */
export async function getByShareCode(shareCode) {
  shareCode = s(shareCode).toUpperCase()
  if (!shareCode) return null
  if (_isTest()) {
    const a = _mem.assignments.find(x => x.share_code === shareCode && x.student_id === '')
    return a ? { ...a, title: a.title || '教辅讲义' } : null
  }
  const m = await dbReady()
  if (!m) return null
  try {
    const admin = m.getSupabaseAdmin()
    const { data, error } = await admin.from(ASSIGN_TABLE).select('*').eq('share_code', shareCode).eq('student_id', '').maybeSingle()
    if (error || !data) return null
    return data
  } catch { return null }
}

/** 学生领取讲义（幂等：同一学生+task 不重复插） */
export async function claimAssignment({ shareCode, studentId }) {
  shareCode = s(shareCode).toUpperCase(); studentId = s(studentId)
  if (!shareCode || !studentId) return { ok: false, reason: '缺少分享码或学生 ID' }

  if (_isTest()) {
    const tpl = _mem.assignments.find(a => a.share_code === shareCode && a.student_id === '')
    if (!tpl) return { ok: false, reason: '分享码无效' }
    let row = _mem.assignments.find(a => a.share_code === shareCode && a.student_id === studentId)
    if (!row) { row = { ...tpl, student_id: studentId }; _mem.assignments.push(row) }
    return { ok: true, taskId: tpl.task_id, title: tpl.title, alreadyClaimed: !!row }
  }

  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  try {
    const { data: tpl, error: e1 } = await admin.from(ASSIGN_TABLE)
      .select('*').eq('share_code', shareCode).eq('student_id', '').maybeSingle()
    if (e1 || !tpl) return { ok: false, reason: '分享码无效或讲义已撤回' }
    if (tpl.status === 'revoked') return { ok: false, reason: '讲义已被老师撤回' }

    const { data: dup, error: e2 } = await admin.from(ASSIGN_TABLE)
      .select('id').eq('task_id', tpl.task_id).eq('student_id', studentId).maybeSingle()
    if (e2) return { ok: false, reason: e2.message }
    // maybeSingle 已解构：dup 即 row（未领取过为 null），不能再用 dup.data
    if (dup) return { ok: true, taskId: tpl.task_id, title: tpl.title, alreadyClaimed: true }

    const now = nowIso()
    const { error: e3 } = await admin.from(ASSIGN_TABLE).insert({
      task_id: tpl.task_id, teacher_id: tpl.teacher_id, student_id: studentId,
      share_code: shareCode, class_name: tpl.class_name, title: tpl.title,
      subject: tpl.subject, grade: tpl.grade, status: 'active',
      created_at: now, updated_at: now,
    })
    if (e3) return { ok: false, reason: e3.message }
    return { ok: true, taskId: tpl.task_id, title: tpl.title, alreadyClaimed: false }
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) }
  }
}

/** 学生「我的讲义」列表（只列已领取的，不含模板行） */
export async function listForStudent(studentId, limit = 50) {
  studentId = s(studentId)
  if (!studentId) return []
  if (_isTest()) {
    return _mem.assignments.filter(a => a.student_id === studentId).slice(0, limit)
      .map(a => ({ ...a, status: 'success' }))
  }
  const m = await dbReady()
  if (!m) return []
  const admin = m.getSupabaseAdmin()
  try {
    const { data: rows, error } = await admin.from(ASSIGN_TABLE).select('*')
      .eq('student_id', studentId).order('created_at', { ascending: false }).limit(limit)
    if (error || !rows?.length) return []
    // 批量取书稿状态（本地兼容层无 .in()，逐条 eq）
    const out = []
    for (const a of rows) {
      const { data: doc } = await admin.from(DOC_TABLE).select('status,title,subject,grade,publish_status')
        .eq('task_id', a.task_id).maybeSingle()
      out.push({ ...a, doc_status: doc?.status || '', doc_title: doc?.title || a.title })
    }
    return out
  } catch { return [] }
}

/** 学生读讲义详情：校验领取关系 → 返回完整 TextbookDoc */
export async function getDetailForStudent(studentId, taskId) {
  studentId = s(studentId); taskId = s(taskId)
  if (!studentId || !taskId) return null
  if (_isTest()) {
    const a = _mem.assignments.find(x => x.student_id === studentId && x.task_id === taskId)
    if (!a) return null
    // 测试模式：从 docStore 内存后端取书稿（与真实链路一致）
    try {
      const docMod = await import('./textbookDocStore.js')
      const doc = await docMod.getDocByTaskId(taskId)
      return { taskId, title: doc?.title || a.title, doc: doc?.doc || null, markdown: doc?.markdown || '', assignment: a }
    } catch {
      return { taskId, title: a.title, doc: null, assignment: a }
    }
  }
  const m = await dbReady()
  if (!m) return null
  const admin = m.getSupabaseAdmin()
  try {
    const { data: rel, error: e1 } = await admin.from(ASSIGN_TABLE).select('id')
      .eq('task_id', taskId).eq('student_id', studentId).maybeSingle()
    if (e1 || !rel) return null   // 未领取 → 无权访问
    const { data: doc, error: e2 } = await admin.from(DOC_TABLE).select('*').eq('task_id', taskId).maybeSingle()
    if (e2 || !doc) return null
    return { taskId, title: doc.title, ...parseDoc(doc), assignment: rel }
  } catch { return null }
}

// ══════════════ 判题（纯函数，可单测） ══════════════

/** 归一化答案：大写、去空白/顿号/逗号/句点 */
function normAnswer(s) {
  return String(s ?? '').toUpperCase().replace(/[\s、,，．.]/g, '')
}
/** 提取选项字母："B. 2" → "B"；"2" → "2" */
function answerKey(s) {
  const t = String(s ?? '').trim()
  const m = t.match(/^([A-Ha-h])(?![A-Za-z])/)
  return m ? m[1].toUpperCase() : t.toUpperCase()
}

/**
 * 判定一道讲义练习的对错。复用 paperAnalysisEngine 的规则：
 *   单选/填空：归一化全等；多选：答案集合全等（无半分，讲义练习按全对才算对）
 * @returns {{correct:boolean, score:number, fullScore:number, errorType:string, errorTypeName:string}}
 */
export function judgeExercise(question, studentAnswer) {
  const qtype = s(question?.qtype || '').toLowerCase()
  const std = s(question?.answer)
  const stu = s(studentAnswer)
  const fullScore = Number(question?.score ?? 1) || 1
  const objective = ['single', 'multiple', 'blank'].includes(qtype) || !!question?.options?.length

  let correct = false
  let partial = false
  if (!std) {
    // 讲义本身缺答案：无法判定，不计对错（老师应在工坊补齐后再发布）
    return { correct: false, score: 0, fullScore, errorType: 'NO_ANSWER', errorTypeName: '讲义未配置答案', unverifiable: true }
  }
  if (qtype === 'multiple') {
    const ss = new Set(normAnswer(stu).split('').filter(Boolean))
    const ts = new Set(normAnswer(std).split('').filter(Boolean))
    const allRight = [...ts].every(c => ss.has(c))
    const noExtra = [...ss].every(c => ts.has(c))
    correct = allRight && noExtra
    partial = allRight && !noExtra && ss.size > 0
  } else if (objective) {
    correct = normAnswer(answerKey(std)) === normAnswer(answerKey(stu))
  } else {
    // solution 解答题：讲义场景按「学生已作答」处理，不做自动判分（避免误判）
    return { correct: false, score: 0, fullScore, errorType: 'MANUAL', errorTypeName: '需老师人工批阅', unverifiable: true }
  }
  const score = correct ? fullScore : (partial ? Math.round(fullScore / 2) : 0)
  let errorType = ''
  let errorTypeName = ''
  if (!correct && !partial) { errorType = qtype === 'multiple' ? 'MISREAD' : 'CONCEPT'; errorTypeName = qtype === 'multiple' ? '审题不明' : '概念不清' }
  else if (partial) { errorType = 'MISREAD'; errorTypeName = '审题不明（漏选）' }
  return { correct, score, fullScore, errorType, errorTypeName }
}

// ══════════════ 提交作答 → 错题归集 ══════════════

/** 回写作答统计到领取行（支撑班级讲义完成率）：只在首次提交时写 submitted_at */
async function recordSubmission({ studentId, taskId, total, correct, wrong }) {
  if (_isTest()) {
    const row = _mem.assignments.find(a => a.task_id === taskId && a.student_id === studentId)
    if (row) {
      if (!row.submitted_at) row.submitted_at = nowIso()
      row.correct_count = correct; row.wrong_count = wrong; row.total_count = total
    }
    return
  }
  const m = await dbReady()
  if (!m) return
  try {
    const admin = m.getSupabaseAdmin()
    const patch = { correct_count: correct, wrong_count: wrong, total_count: total, updated_at: nowIso() }
    const { data: row } = await admin.from(ASSIGN_TABLE).select('submitted_at')
      .eq('task_id', taskId).eq('student_id', studentId).maybeSingle()
    if (!row) return
    if (!row.submitted_at) patch.submitted_at = nowIso()
    await admin.from(ASSIGN_TABLE).update(patch).eq('task_id', taskId).eq('student_id', studentId)
  } catch { /* 统计回写失败不阻断作答结果 */ }
}

/**
 * 学生提交一组练习作答。后端重新判题（不信任前端），
 * 答错的客观题写入 student_mistake_book（dedupe_key 含 task_id 防与试卷诊断撞键）。
 * @param {{studentId, taskId, assignmentTitle, subject, answers: Array<{questionId, stem, qtype, options, answer, analysis, knowledgePoint, studentAnswer}>}} p
 */
export async function submitAnswers({ studentId, taskId, assignmentTitle, subject, answers }) {
  studentId = s(studentId); taskId = s(taskId)
  if (!studentId || !taskId) return { ok: false, reason: '缺少学生 ID 或 taskId' }
  const list = Array.isArray(answers) ? answers : []
  if (!list.length) return { ok: false, reason: '没有作答内容' }

  // 后端重新判题
  const graded = list.map(a => ({ ...a, ...judgeExercise(a, a.studentAnswer) }))
  const wrong = graded.filter(g => !g.correct && !g.unverifiable)
  const right = graded.filter(g => g.correct)
  const skipped = graded.filter(g => g.unverifiable)

  if (_isTest()) {
    for (const w of wrong) {
      _mem.mistakes.push({
        user_id: studentId, question_no: s(w.questionId), stem: s(w.stem),
        standard_answer: s(w.answer), student_answer: s(w.studentAnswer),
        dedupe_key: `讲义|${taskId}|${s(w.questionId)}`,
      })
    }
    await recordSubmission({ studentId, taskId, total: graded.length, correct: right.length, wrong: wrong.length })
    return { ok: true, total: graded.length, correct: right.length, wrong: wrong.length, skipped: skipped.length, mistakesSaved: wrong.length, graded }
  }

  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  let saved = 0
  try {
    for (const w of wrong) {
      const no = s(w.questionId)
      const dedupeKey = `讲义|${taskId}|${no}`
      const stemText = [s(w.stem), ...(w.options || []).map(o => `${s(o.key)}. ${s(o.text)}`)].join('\n')
      const row = {
        user_id: studentId,
        exam_name: s(assignmentTitle) || '教辅讲义练习',
        exam_date: new Date().toISOString().slice(0, 10),
        subject: s(subject) || '数学',
        grade: '',
        question_no: no,
        question_type: qtypeLabel(w.qtype),
        stem: stemText || '题干缺失',
        stem_image_url: null,
        standard_answer: s(w.answer),
        student_answer: s(w.studentAnswer),
        error_type: w.errorType || 'CONCEPT',
        error_type_name: w.errorTypeName || '概念不清',
        error_reason: s(w.analysis),
        knowledge_point: (w.knowledgePoint || '').toString(),
        topic: '讲义练习',
        full_score: Number(w.fullScore || 1),
        score: 0,
        lost_score: Number(w.fullScore || 1),
        dedupe_key: dedupeKey,
        updated_at: nowIso(),
      }
      // 先查后 upsert（兼容层无 upsert）
      const { data: exists } = await admin.from(MISTAKE_TABLE).select('id')
        .eq('user_id', studentId).eq('dedupe_key', dedupeKey).maybeSingle()
      // maybeSingle 已解构：exists 即 row（首次为 null），不能再用 exists.data
      if (exists) {
        const { error } = await admin.from(MISTAKE_TABLE).update(row)
          .eq('user_id', studentId).eq('dedupe_key', dedupeKey)
        if (!error) saved++
      } else {
        const { error } = await admin.from(MISTAKE_TABLE).insert({ ...row, created_at: nowIso() })
        if (!error) saved++
      }
    }
    await recordSubmission({ studentId, taskId, total: graded.length, correct: right.length, wrong: wrong.length })
    return { ok: true, total: graded.length, correct: right.length, wrong: wrong.length, skipped: skipped.length, mistakesSaved: saved, graded }
  } catch (err) {
    // 判题结果照常返回，错题归集失败不阻断学生看结果
    console.warn('[assignmentStore] 错题归集异常:', err?.message)
    return { ok: true, total: graded.length, correct: right.length, wrong: wrong.length, skipped: skipped.length, mistakesSaved: 0, graded }
  }
}

function qtypeLabel(q) {
  return ({ single: '单选题', multiple: '多选题', blank: '填空题', solution: '解答题' })[s(q).toLowerCase()] || s(q) || '单选题'
}
