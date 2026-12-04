/**
 * 绑定角色守卫 · 数据纯净底线
 *
 * 铁律：
 *  1. 教师账号（profiles.role / auth_accounts.role = teacher）绝不能作为学生建档或被绑定；
 *  2. 被绑定的 teacher_id 必须确为教师角色；
 *  3. 不允许自己绑自己（老师↔学生同一 id）。
 *
 * 应用层 + DB 触发器双层防护；任何违反都抛 ROLE_VIOLATION，路由层映射为 HTTP 400。
 */
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../../teacher-api/node_modules/pg') }
const { Pool } = pg

let __pool
function pool() {
  if (!__pool) {
    __pool = new Pool({
      host: process.env.PG_HOST || '127.0.0.1',
      port: Number(process.env.PG_PORT) || 5432,
      database: process.env.PG_DATABASE || 'teacherapi',
      user: process.env.PG_USER || 'teacherapi',
      password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
      max: 2,
    })
  }
  return __pool
}

export class RoleViolationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'RoleViolationError'
    this.code = 'ROLE_VIOLATION'
  }
}

async function roleSet(userId) {
  if (!userId) return new Set()
  const { rows } = await pool().query(
    `SELECT role FROM profiles WHERE id = $1
     UNION
     SELECT role FROM auth_accounts WHERE id = $1`,
    [userId],
  )
  return new Set(rows.map((r) => String(r.role || '')).filter(Boolean))
}

/** 学生侧角色校验：教师账号绝不可以是学生 */
export async function assertStudentRole(userId, label = '学生') {
  const roles = await roleSet(userId)
  if (roles.has('teacher')) {
    console.warn('[ROLE_GUARD][拦截] 教师账号试图作为学生', { userId, label, roles: [...roles] })
    throw new RoleViolationError('教师账号不能作为学生建档或绑定，请切换学生账号')
  }
  return true
}

/** 教师侧角色校验：被绑定的账号必须确实是老师 */
export async function assertTeacherRole(userId, label = '老师') {
  const roles = await roleSet(userId)
  if (!roles.size) {
    throw new RoleViolationError('未找到该老师账号，请确认邀请码或手机号')
  }
  if (!roles.has('teacher') || roles.has('student')) {
    console.warn('[ROLE_GUARD][拦截] 非教师账号试图作为老师被绑定', { userId, label, roles: [...roles] })
    throw new RoleViolationError('该账号不是教师身份，不能绑定为老师')
  }
  return true
}

/** 自己不能绑自己 */
export function assertNotSelf(a, b, message = '不能把自己绑定为自己的学生或老师') {
  if (a && b && String(a) === String(b)) throw new RoleViolationError(message)
}

export function isRoleViolation(error) {
  return Boolean(error && (error.code === 'ROLE_VIOLATION' || error instanceof RoleViolationError))
}
