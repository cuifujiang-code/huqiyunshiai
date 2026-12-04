/**
 * To B 班级组织架构 store（建班 / 邀请码 / 免审批链接 / 入班审批 / 成员管理）
 *
 * 表：classes + class_members（038 迁移）
 * 双后端：DB_BACKEND=local → 本地 PG（supabaseLocal.js，线上实际），否则 Supabase 云端。
 * 兼容层不支持 .in()/.upsert()/join：一律先 select 再 insert/update；多表应用层关联。
 *
 * 入班模式：
 *   - 邀请码 join_code → class_members(status=pending, source=code) → 老师审批 active
 *   - 免审批链接 link_token → class_members(status=active, source=link) 直接入班
 * 两种模式成功后均触发「补插该班历史已发布讲义的领取行」，保证新老学生讲义一致。
 */

const CLASS_TABLE = 'classes'
const MEMBER_TABLE = 'class_members'

// ── 测试模式（CLASS_TEST_MODE=1，内存后端，生产不受影响）──
const _mem = { classes: [], members: [] }
export function __testReset() { _mem.classes = []; _mem.members = [] }
const _isTest = () => process.env.CLASS_TEST_MODE === '1'

let _backendPromise = null
function resolveBackend() {
  if (!_backendPromise) {
    _backendPromise = (async () => {
      if (process.env.DB_BACKEND === 'local') {
        try { return await import('../supabaseLocal.js') }
        catch (e) { console.warn('[classStore] 本地 PG 加载失败，回退 Supabase:', e?.message) }
      }
      return await import('../supabaseAdmin.js')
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

/** 6 位邀请码（去混淆：无 I/O/0/1） */
export function generateJoinCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)]
  return out
}

/** 32 位免审批链接 token（十六进制） */
export function generateLinkToken() {
  let out = ''
  const hex = '0123456789abcdef'
  for (let i = 0; i < 32; i++) out += hex[Math.floor(Math.random() * 16)]
  return out
}

// ══════════════ 班级 CRUD（教师）══════════════

/**
 * 创建班级：生成唯一 join_code + link_token，插 classes 行
 */
export async function createClass({ teacherId, name, grade = '', subject = '数学' }) {
  teacherId = s(teacherId); name = s(name)
  if (!teacherId) return { ok: false, reason: '缺少老师 ID' }
  if (!name) return { ok: false, reason: '请填写班级名称' }

  if (_isTest()) {
    if (_mem.classes.some(c => c.teacher_id === teacherId && c.name === name)) {
      return { ok: false, reason: '班级名称已存在' }
    }
    const row = {
      id: 'cls_' + Date.now(), teacher_id: teacherId, name, grade: s(grade), subject: s(subject),
      join_code: generateJoinCode(), link_token: generateLinkToken(), status: 'active',
      created_at: nowIso(), updated_at: nowIso(),
    }
    _mem.classes.push(row)
    return { ok: true, class: row }
  }

  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  try {
    // 同名校验（兼容层无 upsert，先查）
    const { data: dup } = await admin.from(CLASS_TABLE).select('id')
      .eq('teacher_id', teacherId).eq('name', name).maybeSingle()
    if (dup) return { ok: false, reason: '班级名称已存在' }

    const joinCode = await _uniqueCode(admin, 'join_code', generateJoinCode)
    const linkToken = await _uniqueCode(admin, 'link_token', generateLinkToken)
    const row = {
      teacher_id: teacherId, name, grade: s(grade), subject: s(subject),
      join_code: joinCode, link_token: linkToken, status: 'active',
      created_at: nowIso(), updated_at: nowIso(),
    }
    const { data, error } = await admin.from(CLASS_TABLE).insert(row).select('*').maybeSingle()
    if (error) return { ok: false, reason: error.message }
    return { ok: true, class: data || { ...row } }
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) }
  }
}

/** 生成不重复的字段值（code/token） */
async function _uniqueCode(admin, column, gen) {
  for (let i = 0; i < 12; i++) {
    const val = gen()
    const { data } = await admin.from(CLASS_TABLE).select('id').eq(column, val).maybeSingle()
    if (!data) return val
  }
  return gen() // 极端兜底，DB UNIQUE 会拦截
}

/** 老师名下班级列表（含成员数） */
export async function listClassesForTeacher(teacherId, { withCount = true } = {}) {
  teacherId = s(teacherId)
  if (!teacherId) return []
  if (_isTest()) {
    return _mem.classes.filter(c => c.teacher_id === teacherId && c.status === 'active')
      .map(c => ({ ...c, memberCount: _mem.members.filter(m => m.class_id === c.id && m.status === 'active').length }))
  }
  const m = await dbReady()
  if (!m) return []
  const admin = m.getSupabaseAdmin()
  try {
    const { data, error } = await admin.from(CLASS_TABLE).select('*')
      .eq('teacher_id', teacherId).order('created_at', { ascending: false }).limit(100)
    if (error || !data?.length) return []
    const out = []
    for (const c of data) {
      if (c.status !== 'active') continue
      let memberCount = 0
      if (withCount) {
        const { data: ms } = await admin.from(MEMBER_TABLE).select('id')
          .eq('class_id', c.id).eq('status', 'active')
        memberCount = ms?.length || 0
      }
      out.push({ ...c, memberCount })
    }
    return out
  } catch { return [] }
}

/** 按 class_id 取班级（含归属校验由调用方做） */
export async function getClassById(classId) {
  classId = s(classId)
  if (!classId) return null
  if (_isTest()) return _mem.classes.find(c => c.id === classId) || null
  const m = await dbReady()
  if (!m) return null
  try {
    const { data } = await m.getSupabaseAdmin().from(CLASS_TABLE).select('*').eq('id', classId).maybeSingle()
    return data || null
  } catch { return null }
}

/** 归档班级（停止新分发，历史记录保留） */
export async function archiveClass(classId, teacherId) {
  classId = s(classId); teacherId = s(teacherId)
  if (_isTest()) {
    const c = _mem.classes.find(x => x.id === classId && x.teacher_id === teacherId)
    if (!c) return { ok: false, reason: '班级不存在' }
    c.status = 'archived'
    return { ok: true }
  }
  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const { error } = await m.getSupabaseAdmin().from(CLASS_TABLE)
    .update({ status: 'archived', updated_at: nowIso() })
    .eq('id', classId).eq('teacher_id', teacherId)
  return error ? { ok: false, reason: error.message } : { ok: true }
}

// ══════════════ 学生入班 ══════════════

/** 按邀请码找班级（供学生输入码后展示班级名） */
export async function getClassByJoinCode(code) {
  code = s(code).toUpperCase()
  if (!code) return null
  if (_isTest()) return _mem.classes.find(c => c.join_code === code && c.status === 'active') || null
  const m = await dbReady()
  if (!m) return null
  try {
    const { data } = await m.getSupabaseAdmin().from(CLASS_TABLE).select('*')
      .eq('join_code', code).eq('status', 'active').maybeSingle()
    return data || null
  } catch { return null }
}

/** 按免审批链接 token 找班级 */
export async function getClassByLinkToken(token) {
  token = s(token)
  if (!token) return null
  if (_isTest()) return _mem.classes.find(c => c.link_token === token && c.status === 'active') || null
  const m = await dbReady()
  if (!m) return null
  try {
    const { data } = await m.getSupabaseAdmin().from(CLASS_TABLE).select('*')
      .eq('link_token', token).eq('status', 'active').maybeSingle()
    return data || null
  } catch { return null }
}

/**
 * 学生申请入班（邀请码 → pending；链接 → active）
 * 成功后由调用方触发补插历史讲义（materializeHistoryForStudent）
 */
export async function joinClass({ classId, studentId, source = 'code' }) {
  classId = s(classId); studentId = s(studentId)
  if (!classId || !studentId) return { ok: false, reason: '缺少班级或学生 ID' }
  const status = source === 'link' ? 'active' : 'pending'

  if (_isTest()) {
    const exist = _mem.members.find(m => m.class_id === classId && m.student_id === studentId)
    if (exist) {
      if (exist.status === 'removed') { exist.status = status; exist.source = source; exist.joined_at = nowIso() }
      return { ok: true, status: exist.status, alreadyJoined: true }
    }
    const row = { id: 'mem_' + Date.now(), class_id: classId, student_id: studentId, role: 'student', status, source, joined_at: nowIso() }
    _mem.members.push(row)
    return { ok: true, status, alreadyJoined: false }
  }

  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  try {
    const { data: exist } = await admin.from(MEMBER_TABLE).select('*')
      .eq('class_id', classId).eq('student_id', studentId).maybeSingle()
    if (exist) {
      if (exist.status === 'removed') {
        const { error } = await admin.from(MEMBER_TABLE)
          .update({ status, source, joined_at: nowIso(), updated_at: nowIso() }).eq('id', exist.id)
        if (error) return { ok: false, reason: error.message }
        return { ok: true, status, alreadyJoined: false }
      }
      return { ok: true, status: exist.status, alreadyJoined: true }
    }
    const { error } = await admin.from(MEMBER_TABLE).insert({
      class_id: classId, student_id: studentId, role: 'student', status, source,
      joined_at: nowIso(), updated_at: nowIso(),
    })
    if (error) return { ok: false, reason: error.message }
    return { ok: true, status, alreadyJoined: false }
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) }
  }
}

/** 老师审批入班申请（pending → active），并触发补插历史讲义 */
export async function approveMember(classId, studentId, teacherId) {
  classId = s(classId); studentId = s(studentId); teacherId = s(teacherId)
  if (_isTest()) {
    const mem = _mem.members.find(m => m.class_id === classId && m.student_id === studentId && m.status === 'pending')
    if (!mem) return { ok: false, reason: '无待审批申请' }
    mem.status = 'active'
    return { ok: true }
  }
  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  try {
    // 归属校验：class 属于该老师
    const { data: cls } = await admin.from(CLASS_TABLE).select('id')
      .eq('id', classId).eq('teacher_id', teacherId).maybeSingle()
    if (!cls) return { ok: false, reason: '班级不存在或无权操作' }
    const { error } = await admin.from(MEMBER_TABLE)
      .update({ status: 'active', updated_at: nowIso() })
      .eq('class_id', classId).eq('student_id', studentId).eq('status', 'pending')
    if (error) return { ok: false, reason: error.message }
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) }
  }
}

/** 老师移出学生（active/pending → removed，保留记录） */
export async function removeMember(classId, studentId, teacherId) {
  classId = s(classId); studentId = s(studentId); teacherId = s(teacherId)
  if (_isTest()) {
    const mem = _mem.members.find(m => m.class_id === classId && m.student_id === studentId)
    if (!mem) return { ok: false, reason: '成员不存在' }
    mem.status = 'removed'
    return { ok: true }
  }
  const m = await dbReady()
  if (!m) return { ok: false, reason: 'DB not configured' }
  const admin = m.getSupabaseAdmin()
  try {
    const { data: cls } = await admin.from(CLASS_TABLE).select('id')
      .eq('id', classId).eq('teacher_id', teacherId).maybeSingle()
    if (!cls) return { ok: false, reason: '班级不存在或无权操作' }
    const { error } = await admin.from(MEMBER_TABLE)
      .update({ status: 'removed', updated_at: nowIso() })
      .eq('class_id', classId).eq('student_id', studentId)
    if (error) return { ok: false, reason: error.message }
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) }
  }
}

/** 班级成员列表（老师视角，含 pending） */
export async function listMembers(classId, teacherId) {
  classId = s(classId)
  if (_isTest()) return _mem.members.filter(m => m.class_id === classId && m.status !== 'removed')
  const m = await dbReady()
  if (!m) return []
  const admin = m.getSupabaseAdmin()
  try {
    if (teacherId) {
      const { data: cls } = await admin.from(CLASS_TABLE).select('id')
        .eq('id', classId).eq('teacher_id', s(teacherId)).maybeSingle()
      if (!cls) return []
    }
    const { data, error } = await admin.from(MEMBER_TABLE).select('*')
      .eq('class_id', classId).order('joined_at', { ascending: false }).limit(500)
    if (error || !data) return []
    return data.filter(x => x.status !== 'removed')
  } catch { return [] }
}

/** 学生已加入的班级列表（active） */
export async function getMyClasses(studentId) {
  studentId = s(studentId)
  if (!studentId) return []
  if (_isTest()) {
    return _mem.members.filter(m => m.student_id === studentId && m.status === 'active')
      .map(m => ({ ...m, class: _mem.classes.find(c => c.id === m.class_id) || null }))
  }
  const m = await dbReady()
  if (!m) return []
  const admin = m.getSupabaseAdmin()
  try {
    const { data: mems } = await admin.from(MEMBER_TABLE).select('*')
      .eq('student_id', studentId).eq('status', 'active').limit(100)
    if (!mems?.length) return []
    const out = []
    for (const mem of mems) {
      const { data: cls } = await admin.from(CLASS_TABLE).select('id,name,grade,subject,teacher_id,status')
        .eq('id', mem.class_id).maybeSingle()
      out.push({ ...mem, class: cls && cls.status === 'active' ? cls : null })
    }
    return out.filter(x => x.class)
  } catch { return [] }
}

/** 学生是否属于某班（active），供讲义详情权限校验复用 */
export async function isActiveMember(classId, studentId) {
  classId = s(classId); studentId = s(studentId)
  if (!classId || !studentId) return false
  if (_isTest()) return _mem.members.some(m => m.class_id === classId && m.student_id === studentId && m.status === 'active')
  const m = await dbReady()
  if (!m) return false
  try {
    const { data } = await m.getSupabaseAdmin().from(MEMBER_TABLE).select('id')
      .eq('class_id', classId).eq('student_id', studentId).eq('status', 'active').maybeSingle()
    return !!data
  } catch { return false }
}
