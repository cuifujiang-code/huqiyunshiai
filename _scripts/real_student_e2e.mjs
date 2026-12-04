/**
 * 真实学生全链路实测（不伪造数据）
 *
 * 对象：d0000001-0001-4001-8001-000000000001（手机 13800000001，12 条真实错题）
 * 流程：自助建档 → 绑定老师 TCH990 → 用真实错题触发 syncDiagnosisToPlan
 */
import { getOrCreateProfile, bindTeacher } from '/var/teacher-api/server/teacher/studentSelfService.js'
import { syncDiagnosisToPlan } from '/var/teacher-api/server/teacher/diagnosisToPlanSync.js'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const pg = require('/var/teacher-api/node_modules/pg')
const pool = new pg.Pool({
  host: '127.0.0.1', port: 5432, database: 'teacherapi',
  user: 'teacherapi', password: 'huqiyunshiai_db_2024',
})

const uid = 'd0000001-0001-4001-8001-000000000001'

// 1) 自助建档
const p = await getOrCreateProfile(uid, { name: '学生0001', grade: '高三', region: '浙江' })
console.log('PROFILE', p.id, '|', p.name, '| code=', p.bind_code)

// 2) 绑定黄金演示老师
const b = await bindTeacher(uid, 'TCH990')
console.log('BOUND_TEACHER', b.teacherId)

// 3) 用真实错题触发同步
const mk = await pool.query(
  'SELECT knowledge_point, score, full_score FROM student_mistake_book WHERE user_id = $1',
  [uid],
)
console.log('REAL_MISTAKES', mk.rows.length)

const rows = mk.rows.map((r) => ({
  knowledgePoint: r.knowledge_point,
  score: Number(r.score || 0),
  fullScore: Number(r.full_score || 0),
}))

const r = await syncDiagnosisToPlan({ userId: uid, results: [{ rows }] })
console.log('SYNC', JSON.stringify(r))

await pool.end()
process.exit(0)
