/**
 * 学生端自助服务（C 端独立）
 *
 * 核心原则：
 *  - 学生注册即可自助建档，不需要老师；
 *  - 家长码由「学生」生成，家长凭码绑定；
 *  - 老师绑定是附加关系（teacher_student_bindings），不影响学生独立使用。
 */
import { createRequire } from 'node:module'
import { assertStudentRole, assertTeacherRole, assertNotSelf } from './bindingRoleGuard.js'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../teacher-api/node_modules/pg') }
const { Pool } = pg

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1', port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi', user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024', max: 5,
})

function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let s = ''
  for (let i = 0; i < 6; i += 1) s += chars[Math.floor(Math.random() * chars.length)]
  return s
}

/** 取学生档案；没有则按注册信息自动建档（含家长邀请码） */
export async function getOrCreateProfile(userId, info = {}) {
  // 教师账号不得自助建档为学生（毒瘤根因：老师访问学生端自动建档案）
  await assertStudentRole(userId, '学生自助建档')
  const exist = await pool.query(
    `SELECT * FROM student_profiles WHERE student_user_id = $1 LIMIT 1`,
    [userId],
  )
  if (exist.rows.length) {
    const p = exist.rows[0]
    if (!p.bind_code) {
      const code = genCode()
      await pool.query(`UPDATE student_profiles SET bind_code = $2 WHERE id = $1`, [p.id, code])
      p.bind_code = code
    }
    return p
  }

  // 自动建档
  let code = genCode()
  for (let i = 0; i < 5; i += 1) {
    const dup = await pool.query(`SELECT 1 FROM student_profiles WHERE bind_code = $1`, [code])
    if (!dup.rows.length) break
    code = genCode()
  }

  // 建档时同步写入 profiles.display_name，否则老师看板只能看到脱敏手机号
  const realName = String(info.name || '').trim()
  if (realName && realName !== '同学') {
    try {
      await pool.query(`UPDATE profiles SET display_name = $2 WHERE id = $1`, [userId, realName])
    } catch (e) {
      console.warn('[studentSelf] 同步 display_name 失败', e?.message || e)
    }
  }

  const { rows } = await pool.query(
    `INSERT INTO student_profiles
       (student_user_id, name, grade, region, bind_code, self_created,
        subject_plan, target_colleges, family_context, subjective_state, academic_baseline)
     VALUES ($1,$2,$3,$4,$5,true,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb)
     RETURNING *`,
    [
      userId,
      String(info.name || '同学').slice(0, 30),
      String(info.grade || '高一'),
      String(info.region || '浙江'),
      code,
      JSON.stringify(info.subject_plan || {}),
      JSON.stringify(info.target_colleges || []),
      JSON.stringify(info.family_context || {}),
      JSON.stringify(info.subjective_state || {}),
      JSON.stringify(info.academic_baseline || {}),
    ],
  )
  return rows[0]
}

/** 学生的完整档案视图：家长是否已绑、老师是否已绑 */
export async function getProfileOverview(userId) {
  const profile = await getOrCreateProfile(userId)
  const parents = await pool.query(
    `SELECT b.id, b.relation, b.created_at FROM parent_student_bindings b
     WHERE b.student_profile_id = $1 AND b.bind_status = 'active'`,
    [profile.id],
  )
  const teachers = await pool.query(
    `SELECT t.id, t.teacher_id, t.created_at FROM teacher_student_bindings t
     WHERE t.student_profile_id = $1 AND t.bind_status = 'active'`,
    [profile.id],
  )
  const plans = await pool.query(
    `SELECT id, title, status, created_at FROM study_plans
     WHERE student_id = $1 ORDER BY created_at DESC LIMIT 5`,
    [profile.id],
  )
  return {
    profile,
    parentInviteCode: profile.bind_code,
    parents: parents.rows,
    teachers: teachers.rows,
    hasTeacher: teachers.rows.length > 0,
    plans: plans.rows,
  }
}

/** 学生更新自己的档案（年级/成绩等） */
export async function updateOwnProfile(userId, patch = {}) {
  const profile = await getOrCreateProfile(userId)
  const sets = []
  const vals = []
  let i = 1
  if (patch.name) { sets.push(`name = $${i++}`); vals.push(String(patch.name).slice(0, 30)) }
  if (patch.grade) { sets.push(`grade = $${i++}`); vals.push(String(patch.grade)) }
  if (patch.region) { sets.push(`region = $${i++}`); vals.push(String(patch.region)) }
  if (patch.subject_plan) { sets.push(`subject_plan = $${i++}::jsonb`); vals.push(JSON.stringify(patch.subject_plan)) }
  if (patch.target_colleges) { sets.push(`target_colleges = $${i++}::jsonb`); vals.push(JSON.stringify(patch.target_colleges)) }
  if (patch.subjective_state) { sets.push(`subjective_state = $${i++}::jsonb`); vals.push(JSON.stringify(patch.subjective_state)) }
  if (patch.academic_baseline) {
    sets.push(`academic_baseline = $${i++}::jsonb`)
    vals.push(JSON.stringify({ ...(profile.academic_baseline || {}), ...patch.academic_baseline }))
  }
  if (!sets.length) return profile
  vals.push(profile.id)
  const { rows } = await pool.query(
    `UPDATE student_profiles SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`,
    vals,
  )
  // 姓名变更要同步到 profiles.display_name，否则老师看板还是旧名字
  if (patch.name) {
    try {
      await pool.query(`UPDATE profiles SET display_name = $2 WHERE id = $1`, [userId, String(patch.name).slice(0, 30)])
    } catch (e) {
      console.warn('[studentSelf] 同步 display_name 失败', e?.message || e)
    }
  }
  return rows[0]
}

/**
 * 学生绑定老师（附加关系）。
 * 输入老师的手机号（老师账号）或 6 位邀请码。
 */
export async function bindTeacher(userId, codeOrPhone) {
  await assertStudentRole(userId, '学生绑定老师')
  const profile = await getOrCreateProfile(userId)
  const raw = String(codeOrPhone || '').trim()
  if (!raw) throw new Error('请输入老师的手机号或邀请码')

  const byPhone = /^1\d{10}$/.test(raw)
  let q
  if (byPhone) {
    q = await pool.query(`SELECT id, role FROM auth_accounts WHERE phone = $1 LIMIT 1`, [raw])
  } else {
    // 老师专属邀请码（TCH88A 形式，存在 profiles.invite_code）
    q = await pool.query(
      `SELECT p.id, p.role FROM profiles p WHERE upper(p.invite_code) = upper($1) LIMIT 1`,
      [raw],
    )
    if (!q.rows.length) {
      q = await pool.query(
        `SELECT id, role FROM auth_accounts WHERE upper(substr(md5(id::text),1,6)) = upper($1) LIMIT 1`,
        [raw],
      )
    }
  }
  const teacher = q.rows[0]
  if (!teacher) throw new Error('未找到该老师，请确认手机号')
  // 双重校验：账号表里角色是老师还不够，profiles 也必须确认，且不能是自己
  await assertTeacherRole(teacher.id, '学生绑定老师')
  assertNotSelf(userId, teacher.id, '不能把自己绑定为自己的老师')

  const { rows } = await pool.query(
    `INSERT INTO teacher_student_bindings (teacher_id, student_profile_id, bind_status)
     VALUES ($1,$2,'active')
     ON CONFLICT (teacher_id, student_profile_id) DO UPDATE SET bind_status = 'active'
     RETURNING *`,
    [teacher.id, profile.id],
  )
  // 老师绑定后，档案归属老师，老师学情看板可见
  await pool.query(`UPDATE student_profiles SET teacher_id = $2 WHERE id = $1`, [profile.id, teacher.id])
  return { binding: rows[0], teacherId: teacher.id }
}

/** 学生看自己的规划（不经过老师/家长接口，避免角色隔离拦截） */
export async function getMyPlan(userId) {
  const profile = await getOrCreateProfile(userId)
  const plan = await pool.query(
    `SELECT * FROM study_plans WHERE student_id = $1 AND status = 'active' LIMIT 1`,
    [profile.id],
  )
  if (!plan.rows.length) return { hasPlan: false, plan: null, nodes: [] }
  const nodes = await pool.query(
    `SELECT * FROM plan_nodes WHERE plan_id = $1 ORDER BY period_start, sort_order`,
    [plan.rows[0].id],
  )
  return { hasPlan: true, plan: plan.rows[0], nodes: nodes.rows, profile }
}

/* ───────────── 学生作业 ───────────── */

export async function listAssignments(userId, { status } = {}) {
  const profile = await getOrCreateProfile(userId)
  const { rows } = await pool.query(
    `SELECT a.*, t.text AS from_teacher_hint
     FROM student_micro_papers a
     LEFT JOIN LATERAL (SELECT ''::text AS text) t ON true
     WHERE a.student_id = $1 AND ($2::text IS NULL OR a.status = $2)
     ORDER BY a.created_at DESC LIMIT 50`,
    [profile.id, status || null],
  )
  return rows
}

export async function getAssignment(userId, id) {
  const profile = await getOrCreateProfile(userId)
  const { rows } = await pool.query(
    `SELECT * FROM student_micro_papers WHERE id = $1 AND student_id = $2`,
    [id, profile.id],
  )
  return rows[0] || null
}

/** 答案归一化：选择题取首字母，忽略大小写与空白 */
function normalizeAnswer(v) {
  const s = String(v ?? '').trim().toUpperCase().replace(/\s+/g, '')
  const m = s.match(/^([A-D])(?![A-Z])/)
  return m ? m[1] : s
}

/**
 * 在线作答 → 判分 → 错题自动归集
 * 有标准答案的题当场判分；答错的题写回 student_mistake_book（用 dedupe_key 幂等）。
 */
export async function saveAnswers(userId, id, answers) {
  const profile = await getOrCreateProfile(userId)
  const found = await pool.query(
    `SELECT * FROM student_micro_papers WHERE id = $1 AND student_id = $2`,
    [id, profile.id],
  )
  const paper = found.rows[0]
  if (!paper) return null

  const qs = Array.isArray(paper.questions) ? paper.questions : []
  let correct = 0
  let wrong = 0
  let skipped = 0
  const wrongItems = []

  for (let i = 0; i < qs.length; i += 1) {
    const q = qs[i] || {}
    const key = String(q.id || i)
    const Ans = normalizeAnswer((answers || {})[key])
    if (!Ans) { skipped += 1; continue }

    let std = q.answer || q.standard_answer || ''
    // 从错题生成的针对性作业：questions[].id 就是原错题 id，反查标准答案
    if (!std && /^[0-9a-f]{8}-/i.test(key)) {
      try {
        const m = await pool.query(
          `SELECT standard_answer FROM student_mistake_book WHERE id = $1 AND user_id = $2 LIMIT 1`,
          [key, String(userId)],
        )
        std = m.rows[0]?.standard_answer || ''
      } catch { /* 查不到就跳过判分 */ }
    }
    if (!std) { skipped += 1; continue }

    if (normalizeAnswer(std) === Ans) {
      correct += 1
    } else {
      wrong += 1
      const stem = String(q.content || q.stem || '').slice(0, 4000)
      const kp = String(q.knowledge_point || q.knowledgePoint || '').slice(0, 120)
      const dedupe = `assignment:${id}:${key}`
      try {
        await pool.query(
          `INSERT INTO student_mistake_book
             (user_id, exam_name, subject, question_no, stem, standard_answer, student_answer,
              knowledge_point, question_type, dedupe_key)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (user_id, dedupe_key)
           DO UPDATE SET student_answer = EXCLUDED.student_answer, updated_at = now(), mastered_at = NULL`,
          [String(userId), String(paper.title || '在线作业').slice(0, 120), String(paper.subject || '数学'),
            String(i + 1), stem, String(std).slice(0, 1000), String((answers || {})[key] || '').slice(0, 1000),
            kp, '作业题', dedupe],
        )
        wrongItems.push({ id: key, stem: stem.slice(0, 80) })
      } catch (e) {
        console.warn('[saveAnswers] 错题归集失败', e?.message || e)
      }
    }
  }

  const { rows } = await pool.query(
    `UPDATE student_micro_papers
     SET answer_sheet = $3::jsonb, status = 'submitted', updated_at = now()
     WHERE id = $1 AND student_id = $2 RETURNING *`,
    [id, profile.id, JSON.stringify(answers || {})],
  )
  console.log('[saveAnswers] 判分完成', id, { correct, wrong, skipped, newMistakes: wrongItems.length })
  return {
    ...(rows[0] || {}),
    grade: { correct, wrong, skipped, total: qs.length, newMistakes: wrongItems.length },
  }
}

/** 老师推送微卷到学生端 */
export async function createAssignment(payload = {}) {
  const { rows } = await pool.query(
    `INSERT INTO student_micro_papers
       (student_id, source, title, subject, questions, related_node_id, from_teacher_id, due_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
     RETURNING *`,
    [
      payload.student_id,
      String(payload.source || 'teacher_remedy'),
      String(payload.title || '补救微卷').slice(0, 120),
      String(payload.subject || '数学'),
      JSON.stringify(payload.questions || []),
      payload.related_node_id || null,
      payload.from_teacher_id || null,
      payload.due_at || null,
    ],
  )
  return rows[0]
}
