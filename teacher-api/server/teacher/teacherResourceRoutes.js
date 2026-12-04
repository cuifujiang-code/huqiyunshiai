/**
 * 教师端资源闭环路由
 *
 * 1) /api/teacher/private-items  —— 私有题 / 我的卷子（增删改查 + 分发）
 * 2) /api/teacher/assignments/from-mistakes —— 从学情详情勾选错题生成针对性作业
 *
 * 安全铁律：所有身份一律取 req.identity.id，不信任前端任何 teacherId / studentId。
 * 凡涉及学生，必须先过 teacher_student_bindings 的 active 绑定校验。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../teacher-api/node_modules/pg') }
const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
})

const json = (res, code, body) => res.status(code).json({ success: code < 400, ...body })
const clean = (v, n = 300) => String(v || '').trim().slice(0, n)
const uuidish = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(v || ''))

/** 老师推送作业 → 学生端铃铛（异步、失败不阻断主流程） */
async function pushAssignmentNotice(profileId, { actorId, title, assignmentId }) {
  try {
    const n = await import('./notificationStore.js')
    const userId = await n.resolveStudentUserId(profileId)
    if (!userId) return
    await n.createNotification({
      userId, type: 'assignment_pushed',
      title: '老师布置了新作业',
      content: `${title || '新作业'}，请到「我的作业」在线作答。`,
      link: '/student/assignments', actorId,
      refType: 'assignment', refId: assignmentId || `${profileId}:${Date.now()}`,
    })
  } catch (e) {
    console.warn('[notify] 作业通知失败', e?.message || e)
  }
}

/** 从教师身份反查某学生档案（必须 active 绑定且学生角色不是 teacher） */
async function boundStudent(teacherId, studentUserId) {
  if (!uuidish(studentUserId)) return null
  const { rows } = await pool.query(
    `SELECT p.id AS profile_id, p.name, p.student_user_id
     FROM teacher_student_bindings b
     JOIN student_profiles p ON p.id = b.student_profile_id
     LEFT JOIN profiles rp ON rp.id = p.student_user_id
     LEFT JOIN auth_accounts ra ON ra.id = p.student_user_id
     WHERE b.teacher_id = $1 AND b.bind_status = 'active'
       AND p.student_user_id = $2
       AND COALESCE(rp.role, ra.role, 'student') <> 'teacher'
     LIMIT 1`,
    [teacherId, studentUserId],
  )
  return rows[0] || null
}

async function insertAssignment({ studentId, title, questions, source, fromTeacherId }) {
  const { rows } = await pool.query(
    `INSERT INTO student_micro_papers
       (student_id, source, title, subject, questions, from_teacher_id, status)
     VALUES ($1,$2,$3,'数学',$4::jsonb,$5,'pending')
     RETURNING id, title, created_at`,
    [studentId, source || 'teacher_remedy', clean(title, 120), JSON.stringify(questions || []), fromTeacherId],
  )
  return rows[0]
}

export function registerTeacherResourceRoutes(app) {
  // ─── 私有题 / 我的卷子 ───────────────────────────────────────────
  app.all(/^\/api\/teacher\/private-items(\/.*)?$/, async (req, res) => {
    const teacherId = req.identity?.id
    if (!teacherId) return json(res, 401, { message: '请先登录后再使用资源库' })

    const rest = String(req.path || '')
      .replace(/^\/api\/teacher\/private-items\/?/, '')
      .split('/').filter(Boolean)
    const m = String(req.method || 'GET').toUpperCase()

    try {
      if (m === 'GET' && rest.length === 0) {
        const kind = ['question', 'paper'].includes(String(req.query?.kind)) ? String(req.query.kind) : null
        const limit = Math.min(100, Math.max(1, Number(req.query?.limit) || 30))
        const offset = Math.max(0, Number(req.query?.offset) || 0)
        const keyword = clean(req.query?.keyword, 60)
        const where = [`teacher_id = $1`]
        const args = [teacherId]
        if (kind) { args.push(kind); where.push(`kind = $${args.length}`) }
        if (keyword) { args.push(`%${keyword}%`); where.push(`(title ILIKE $${args.length} OR content_html ILIKE $${args.length})`) }
        const { rows } = await pool.query(
          `SELECT id, kind, title, source_qid, subject, meta,
                  left(content_html, 260) AS preview,
                  jsonb_array_length(questions) AS question_count,
                  created_at, updated_at
           FROM teacher_private_items
           WHERE ${where.join(' AND ')}
           ORDER BY updated_at DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
          [...args, limit, offset],
        )
        const cnt = await pool.query(
          `SELECT count(*)::int AS total FROM teacher_private_items WHERE ${where.join(' AND ')}`, args,
        )
        return json(res, 200, { items: rows, total: cnt.rows[0]?.total || 0 })
      }

      if (m === 'GET' && rest.length === 1) {
        const { rows } = await pool.query(
          `SELECT * FROM teacher_private_items WHERE id = $1 AND teacher_id = $2`,
          [rest[0], teacherId],
        )
        return rows[0] ? json(res, 200, { item: rows[0] }) : json(res, 404, { message: '资源不存在或已被删除' })
      }

      if (m === 'POST' && rest.length === 0) {
        const b = req.body || {}
        const kind = ['question', 'paper'].includes(b.kind) ? b.kind : 'question'
        const title = clean(b.title || (kind === 'paper' ? '未命名卷子' : '未命名私有题'), 120) || '未命名资源'
        const questions = Array.isArray(b.questions) ? b.questions.slice(0, 200) : []
        const { rows } = await pool.query(
          `INSERT INTO teacher_private_items
             (teacher_id, kind, title, content_html, questions, meta, source_qid, subject)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8)
           RETURNING *`,
          [teacherId, kind, title, String(b.content_html || '').slice(0, 400000),
            JSON.stringify(questions), JSON.stringify(b.meta || {}),
            b.source_qid ? String(b.source_qid).slice(0, 100) : null, clean(b.subject || '数学', 40)],
        )
        console.log('[private-items] 新建', teacherId, kind, title)
        return json(res, 200, { item: rows[0] })
      }

      if ((m === 'PATCH' || m === 'PUT') && rest.length === 1) {
        const b = req.body || {}
        const { rows } = await pool.query(
          `UPDATE teacher_private_items
           SET title = COALESCE($3, title),
               content_html = COALESCE($4, content_html),
               questions = COALESCE($5::jsonb, questions),
               meta = COALESCE($6::jsonb, meta)
           WHERE id = $1 AND teacher_id = $2 RETURNING *`,
          [rest[0], teacherId,
            b.title != null ? clean(b.title, 120) : null,
            b.content_html != null ? String(b.content_html).slice(0, 400000) : null,
            b.questions != null ? JSON.stringify(b.questions) : null,
            b.meta != null ? JSON.stringify(b.meta) : null],
        )
        return rows[0] ? json(res, 200, { item: rows[0] }) : json(res, 404, { message: '资源不存在或已被删除' })
      }

      if (m === 'DELETE' && rest.length === 1) {
        const { rowCount } = await pool.query(
          `DELETE FROM teacher_private_items WHERE id = $1 AND teacher_id = $2`, [rest[0], teacherId],
        )
        return rowCount ? json(res, 200, { deleted: true }) : json(res, 404, { message: '资源不存在或已被删除' })
      }

      // 分发卷子 / 私有题给学生（可多人）
      if (m === 'POST' && rest.length === 2 && rest[1] === 'distribute') {
        const b = req.body || {}
        const { rows: items } = await pool.query(
          `SELECT * FROM teacher_private_items WHERE id = $1 AND teacher_id = $2`, [rest[0], teacherId],
        )
        const item = items[0]
        if (!item) return json(res, 404, { message: '资源不存在或已被删除' })
        const ids = Array.isArray(b.studentIds) ? b.studentIds : []
        if (!ids.length) return json(res, 400, { message: '请先选择要分发的学生' })
        const created = []
        const skipped = []
        for (const sid of ids) {
          const stu = await boundStudent(teacherId, sid)
          if (!stu) { skipped.push(sid); continue }
          const q = (item.questions && item.questions.length)
            ? item.questions
            : [{ id: item.id, content: String(item.content_html || '').replace(/<[^>]+>/g, ' ').slice(0, 1200) }]
          const a = await insertAssignment({
            studentId: stu.profile_id,
            title: item.title,
            questions: q,
            source: 'teacher_remedy',
            fromTeacherId: teacherId,
          })
          created.push({ studentUserId: sid, name: stu.name, assignmentId: a.id })
          await pushAssignmentNotice(stu.profile_id, { actorId: teacherId, title: item.title, assignmentId: a.id })
        }
        console.log('[private-items] 分发', item.title, created.length, '人')
        return json(res, 200, { created, skipped, message: `已分发给 ${created.length} 位学生${skipped.length ? `，${skipped.length} 位因未绑定被跳过` : ''}` })
      }

      return json(res, 404, { message: '该资源操作不存在' })
    } catch (e) {
      console.error('[private-items]', e?.message || e)
      return json(res, 500, { message: '资源库暂时不可用，请稍后重试' })
    }
  })

  // ─── 学情详情：勾选错题 → 针对性作业 ──────────────────────────────
  app.all(/^\/api\/teacher\/assignments\/from-mistakes$/, async (req, res) => {
    if (String(req.method || '').toUpperCase() !== 'POST') {
      return json(res, 405, { message: '不支持该请求方式' })
    }
    const teacherId = req.identity?.id
    if (!teacherId) return json(res, 401, { message: '请先登录' })
    try {
      const b = req.body || {}
      const stu = await boundStudent(teacherId, b.studentUserId)
      if (!stu) return json(res, 403, { message: '该学生未绑定到你的账号，无法布置作业' })
      const ids = Array.isArray(b.mistakeIds) ? b.mistakeIds.filter(uuidish) : []
      if (!ids.length) return json(res, 400, { message: '请先勾选至少一道错题' })

      const { rows: mistakes } = await pool.query(
        `SELECT id, stem, knowledge_point, topic, question_type, error_type_name
         FROM student_mistake_book
         WHERE user_id = $1 AND id = ANY($2::uuid[])
         ORDER BY created_at DESC LIMIT 50`,
        [b.studentUserId, ids],
      )
      if (!mistakes.length) return json(res, 404, { message: '所选错题已不存在，请刷新后重试' })

      const questions = mistakes.map((m, i) => {
        const kp = m.knowledge_point || m.topic || ''
        const content = `${m.stem || '（题干缺失）'}${kp ? `\n【薄弱知识点】${kp}` : ''}`
        return { id: m.id, content, difficulty: m.error_type_name || '', no: i + 1 }
      })
      const nodes = (await pool.query(
        `SELECT n.title FROM plan_nodes n
         JOIN study_plans s ON s.id = n.plan_id
         WHERE s.student_id = $1 AND n.risk_level = 'red'
         ORDER BY n.sort_order LIMIT 3`,
        [stu.profile_id],
      )).rows.map((r) => r.title)
      const title = clean(b.title, 120) ||
        `针对性作业 · ${stu.name || '学生'} · ${new Date().toLocaleDateString('zh-CN')}`
      const a = await insertAssignment({
        studentId: stu.profile_id, title, questions,
        source: 'teacher_remedy', fromTeacherId: teacherId,
      })
      await pushAssignmentNotice(stu.profile_id, { actorId: teacherId, title, assignmentId: a.id })
      console.log('[from-mistakes] 老师布置', teacherId, '→', stu.name, questions.length, '题', nodes.length, '个红灯节点')
      return json(res, 200, {
        assignment: a,
        questionCount: questions.length,
        focusNodes: nodes,
        message: `已把 ${questions.length} 道错题推送给 ${stu.name || '学生'}`,
      })
    } catch (e) {
      console.error('[from-mistakes]', e?.message || e)
      return json(res, 500, { message: '布置失败，请稍后重试' })
    }
  })

  // ─── 老师可分发对象列表（只返回自己绑定的学生）────────────────────
  app.all(/^\/api\/teacher\/assignable-students$/, async (req, res) => {
    if (String(req.method || '').toUpperCase() !== 'GET') return json(res, 405, { message: '不支持该请求方式' })
    const teacherId = req.identity?.id
    if (!teacherId) return json(res, 401, { message: '请先登录' })
    try {
      const { rows } = await pool.query(
        `SELECT p.student_user_id AS id, p.name, p.grade
         FROM teacher_student_bindings b
         JOIN student_profiles p ON p.id = b.student_profile_id
         LEFT JOIN profiles rp ON rp.id = p.student_user_id
         LEFT JOIN auth_accounts ra ON ra.id = p.student_user_id
         WHERE b.teacher_id = $1 AND b.bind_status = 'active'
           AND COALESCE(rp.role, ra.role, 'student') <> 'teacher'
         ORDER BY p.name`,
        [teacherId],
      )
      return json(res, 200, { students: rows })
    } catch (e) {
      console.error('[assignable-students]', e?.message || e)
      return json(res, 500, { message: '加载学生列表失败' })
    }
  })
}
