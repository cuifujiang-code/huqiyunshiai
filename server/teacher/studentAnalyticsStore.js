/**
 * 教师端「学生学情监控」聚合
 *
 * 数据源：student_mistake_book（学生错题，已由试卷诊断自动归集）
 * 产出：
 *   - classRadar          全体学生平均掌握度（6 大知识板块）
 *   - topKnowledgePoints  高频错题知识点排行
 *   - students            按学生的掌握度/错题数概览
 *
 * ⚠️ 当前数据模型没有「教师-学生绑定」表（只有家长-学生绑定），
 *    因此 scope=all 表示聚合全平台学生；待后续建成师-生绑定后，
 *    只需在查询处加 teacher_id 过滤即可，返回结构不变。
 */
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '../supabaseAdmin.js'
import { buildRadarDimensions } from '../student/knowledgeRadar.js'

const TABLE = 'student_mistake_book'
const MAX_ROWS = 5000

function emptyResult() {
  return {
    scope: 'all',
    classId: '',
    totalStudents: 0,
    totalMistakes: 0,
    classRadar: buildRadarDimensions([]),
    topKnowledgePoints: [],
    students: [],
    assignmentCompletion: [],
  }
}

/**
 * @param {{subject?:string, classId?:string, teacherId?:string}} opts
 */
export async function getStudentAnalytics({ subject = '', classId = '', teacherId = '' } = {}) {
  if (!isSupabaseAdminConfigured()) {
    console.warn('[studentAnalytics] 数据库未配置，返回空结果')
    return emptyResult()
  }

  const admin = getSupabaseAdmin()

  // ── 班级过滤：先查 class_members 得学生 ID，再逐条过滤（兼容层无 .in()）──
  let classStudentIds = null
  if (classId) {
    try {
      const { data: members } = await admin.from('class_members').select('student_id')
        .eq('class_id', classId).eq('status', 'active').limit(500)
      classStudentIds = (members || []).map(m => String(m.student_id)).filter(Boolean)
    } catch (e) {
      console.warn('[studentAnalytics] 查询班级成员失败:', e?.message)
      classStudentIds = []
    }
  }

  // 错题查询：逐条 user_id 过滤（无 .in()，并发 eq）
  let rows = []
  if (classStudentIds && classStudentIds.length === 0) {
    // 指定了班级但无人 → 空数据
    rows = []
  } else {
    let query = admin
      .from(TABLE)
      .select('id,user_id,subject,grade,knowledge_point,topic,question_type,stem,full_score,score,lost_score,mastered_at,created_at')
      .limit(MAX_ROWS)
    if (subject) query = query.eq('subject', subject)
    const { data, error } = await query
    if (error) throw new Error(error.message)
    let all = data ?? []
    if (classStudentIds) {
      const idSet = new Set(classStudentIds)
      rows = all.filter(r => idSet.has(String(r.user_id || '')))
    } else {
      rows = all
    }
  }
  if (rows.length === 0 && !classId) return emptyResult()

  // ── 按学生聚合 ──
  const byUser = new Map()
  for (const r of rows) {
    const uid = String(r.user_id || '')
    if (!uid) continue
    if (!byUser.has(uid)) byUser.set(uid, [])
    byUser.get(uid).push(r)
  }

  // 查学生手机号做脱敏显示（本地 PG 兼容层不支持 in()，并发逐条查，最多 50 人）
  const phoneMap = new Map()
  try {
    const ids = [...byUser.keys()].slice(0, 50)
    const found = await Promise.all(
      ids.map(async (id) => {
        try {
          const { data } = await admin.from('profiles').select('id,phone').eq('id', id).maybeSingle()
          return data?.phone ? [id, data.phone] : null
        } catch {
          return null
        }
      }),
    )
    for (const item of found) if (item) phoneMap.set(item[0], item[1])
  } catch (e) {
    console.warn('[studentAnalytics] 查询学生手机号失败（降级为 uid 显示）:', e?.message)
  }

  const maskPhone = (p) => {
    // 兼容 E.164（+8613800000001）：先取纯数字，再取末 11 位（去掉国家码 86）
    const digits = String(p || '').replace(/\D/g, '')
    if (digits.length < 7) return String(p || '')
    const local = digits.length > 11 ? digits.slice(-11) : digits
    return `${local.slice(0, 3)}****${local.slice(-4)}`
  }

  const students = [...byUser.entries()]
    .map(([uid, list]) => {
      const radar = buildRadarDimensions(list)
      // 整体掌握度用「全量失分率」+ 小样本平滑，而非 6 维简单平均
      // （6 维平均会被大量 100 分的空板块拉平，算出「错 12 题却 88% 掌握」的误导值）
      const lostSum = list.reduce((s, x) => s + (Number(x.lost_score) || 0), 0)
      const fullSum = list.reduce((s, x) => s + (Number(x.full_score) || 0), 0)
      const avgMastery =
        fullSum > 0 ? Math.max(0, Math.round(100 * (1 - lostSum / (fullSum + 50)))) : 70
      const masteredCount = list.filter((x) => x.mastered_at).length
      const phone = phoneMap.get(uid)
      return {
        userId: uid,
        // 优先脱敏手机号，其次用 uid 后 6 位（UUID 前段常相同，用后段才不重名）
        displayName: phone ? maskPhone(phone) : `学生-${uid.slice(-6)}`,
        mistakeCount: list.length,
        masteredCount,
        avgMastery,
        radar,
      }
    })
    .sort((a, b) => b.mistakeCount - a.mistakeCount)

  // ── 按知识点聚合（高频错题排行）──
  const byKp = new Map()
  for (const r of rows) {
    const kp = String(r.knowledge_point || '').trim() || '未标注'
    if (!byKp.has(kp)) {
      byKp.set(kp, { knowledge_point: kp, wrongCount: 0, users: new Set(), lostSum: 0, fullSum: 0 })
    }
    const b = byKp.get(kp)
    b.wrongCount += 1
    if (r.user_id) b.users.add(String(r.user_id))
    b.lostSum += Number(r.lost_score) || 0
    b.fullSum += Number(r.full_score) || 0
  }

  const topKnowledgePoints = [...byKp.values()]
    .map((b) => ({
      knowledge_point: b.knowledge_point,
      wrongCount: b.wrongCount,
      studentCount: b.users.size,
      avgLostRate: b.fullSum > 0 ? Math.round((b.lostSum / b.fullSum) * 100) / 100 : null,
    }))
    .sort((a, b) => b.wrongCount - a.wrongCount)
    .slice(0, 20)

  // ── 讲义完成率（班级维度）──
  // 数据源 student_assignments：模板行 student_id='' 是分发目标，领取行是各学生。
  // 完成率 = 已提交(submitted_at 非空) / 分发目标人数；正确率 = correct/(correct+wrong)。
  let assignmentCompletion = []
  if (classId) {
    try {
      const { data: assigns } = await admin.from('student_assignments').select(
        'task_id,student_id,title,submitted_at,correct_count,wrong_count,total_count,created_at'
      ).eq('class_id', classId).limit(2000)
      const byTask = new Map()
      for (const a of (assigns || [])) {
        const tid = String(a.task_id || '')
        if (!tid) continue
        if (!byTask.has(tid)) byTask.set(tid, { taskId: tid, title: String(a.title || '教辅讲义'), targets: new Set(), submitted: [], notSubmitted: [] })
        const b = byTask.get(tid)
        const sid = String(a.student_id || '')
        if (!sid) continue // 模板行不计入个人完成
        b.targets.add(sid)
        if (a.submitted_at) {
          const c = Number(a.correct_count) || 0
          const w = Number(a.wrong_count) || 0
          b.submitted.push({ studentId: sid, correct: c, wrong: w, total: Number(a.total_count) || c + w })
        } else {
          b.notSubmitted.push(sid)
        }
      }
      // 补手机号显示名
      const allIds = [...new Set([...byTask.values()].flatMap(b => [...b.targets]))].slice(0, 100)
      const names = new Map()
      try {
        const found = await Promise.all(allIds.map(async (id) => {
          try {
            const { data } = await admin.from('profiles').select('phone').eq('id', id).maybeSingle()
            return data?.phone ? [id, maskPhone(data.phone)] : null
          } catch { return null }
        }))
        for (const it of found) if (it) names.set(it[0], it[1])
      } catch { /* ignore */ }
      const label = (id) => names.get(id) || `学生-${String(id).slice(-6)}`

      assignmentCompletion = [...byTask.values()].map(b => {
        const targetCount = b.targets.size
        const correctSum = b.submitted.reduce((s, x) => s + x.correct, 0)
        const ansSum = b.submitted.reduce((s, x) => s + x.correct + x.wrong, 0)
        return {
          taskId: b.taskId,
          title: b.title,
          assignedCount: targetCount,
          submittedCount: b.submitted.length,
          notSubmittedCount: b.notSubmitted.length,
          notSubmittedNames: b.notSubmitted.map(label),
          accuracy: ansSum > 0 ? Math.round((correctSum / ansSum) * 100) : null,
        }
      }).sort((a, b) => b.assignedCount - a.assignedCount)
    } catch (e) {
      console.warn('[studentAnalytics] 讲义完成率聚合失败:', e?.message)
    }
  }

  return {
    scope: classId ? 'class' : 'all',
    classId: classId || '',
    totalStudents: byUser.size,
    totalMistakes: rows.length,
    classRadar: buildRadarDimensions(rows),
    topKnowledgePoints,
    students,
    assignmentCompletion,
  }
}
