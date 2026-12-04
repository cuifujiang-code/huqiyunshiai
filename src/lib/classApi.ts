/** To B 班级组织 API：教师建班/成员管理 + 学生入班/我的班级 */
import { postApiJson } from './postApiJson'

// ══════════════ 类型 ══════════════

export interface ClassItem {
  id: string
  teacher_id: string
  name: string
  grade: string
  subject: string
  join_code: string
  link_token: string
  status: string
  memberCount?: number
  created_at?: string
}

export interface ClassMember {
  id: string
  class_id: string
  student_id: string
  role: string
  status: 'pending' | 'active' | 'removed'
  source: 'code' | 'link'
  joined_at: string
  displayName?: string
}

export interface MyClass {
  id: string
  class_id: string
  student_id: string
  status: string
  source: string
  joined_at: string
  class: { id: string; name: string; grade: string; subject: string; teacher_id: string } | null
}

// ══════════════ 教师端 ══════════════

/** 创建班级 */
export async function createClass(params: {
  teacherId: string; name: string; grade?: string; subject?: string
}): Promise<ClassItem> {
  const r = await postApiJson<{ success: boolean; class?: ClassItem; message?: string }>(
    '/api/teacher/classes/create', params, '创建班级',
  )
  if (r.kind === 'success' && r.data.success && r.data.class) return r.data.class
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '创建失败'))
}

/** 教师名下班级列表 */
export async function fetchTeacherClasses(teacherId: string): Promise<ClassItem[]> {
  const r = await postApiJson<{ success: boolean; classes?: ClassItem[]; message?: string }>(
    `/api/teacher/classes/list?teacherId=${encodeURIComponent(teacherId)}`,
    null, '班级列表', { method: 'GET', timeoutMs: 30_000 },
  )
  if (r.kind === 'success' && r.data.success) return r.data.classes || []
  return []
}

/** 班级成员列表（含待审批） */
export async function fetchClassMembers(classId: string, teacherId: string): Promise<ClassMember[]> {
  const r = await postApiJson<{ success: boolean; members?: ClassMember[]; message?: string }>(
    `/api/teacher/classes/members?classId=${encodeURIComponent(classId)}&teacherId=${encodeURIComponent(teacherId)}`,
    null, '班级成员', { method: 'GET', timeoutMs: 30_000 },
  )
  if (r.kind === 'success' && r.data.success) return r.data.members || []
  return []
}

/** 审批入班申请，返回补插的历史讲义数 */
export async function approveClassMember(classId: string, studentId: string, teacherId: string): Promise<number> {
  const r = await postApiJson<{ success: boolean; backfilled?: number; message?: string }>(
    '/api/teacher/classes/approve', { classId, studentId, teacherId }, '审批入班',
  )
  if (r.kind === 'success' && r.data.success) return r.data.backfilled || 0
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '审批失败'))
}

/** 移出班级 */
export async function removeClassMember(classId: string, studentId: string, teacherId: string): Promise<void> {
  const r = await postApiJson<{ success: boolean; message?: string }>(
    '/api/teacher/classes/remove', { classId, studentId, teacherId }, '移出班级',
  )
  if (!(r.kind === 'success' && r.data.success)) {
    throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '移出失败'))
  }
}

/** 归档班级 */
export async function archiveClassApi(classId: string, teacherId: string): Promise<void> {
  const r = await postApiJson<{ success: boolean; message?: string }>(
    '/api/teacher/classes/archive', { classId, teacherId }, '归档班级',
  )
  if (!(r.kind === 'success' && r.data.success)) {
    throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '归档失败'))
  }
}

// ══════════════ 学生端 ══════════════

/** 按邀请码预览班级 */
export async function previewClassByCode(code: string): Promise<{ id: string; name: string; grade: string; subject: string }> {
  const r = await postApiJson<{ success: boolean; class?: { id: string; name: string; grade: string; subject: string }; message?: string }>(
    `/api/student/classes/by-code?code=${encodeURIComponent(code)}`,
    null, '查询邀请码', { method: 'GET', timeoutMs: 30_000 },
  )
  if (r.kind === 'success' && r.data.success && r.data.class) return r.data.class
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '邀请码无效'))
}

/** 凭邀请码申请入班（pending） */
export async function joinClassByCode(code: string, studentId: string): Promise<{
  classId: string; className: string; status: string; alreadyJoined: boolean
}> {
  const r = await postApiJson<{ success: boolean; classId?: string; className?: string; status?: string; alreadyJoined?: boolean; message?: string }>(
    '/api/student/classes/join-code', { code, studentId }, '申请入班',
  )
  if (r.kind === 'success' && r.data.success) {
    return {
      classId: r.data.classId || '', className: r.data.className || '',
      status: r.data.status || 'pending', alreadyJoined: !!r.data.alreadyJoined,
    }
  }
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '申请入班失败'))
}

/** 凭免审批链接 token 入班（active），返回补插历史讲义数 */
export async function joinClassByLink(token: string, studentId: string): Promise<{
  classId: string; className: string; status: string; backfilled: number; alreadyJoined: boolean
}> {
  const r = await postApiJson<{ success: boolean; classId?: string; className?: string; status?: string; backfilled?: number; alreadyJoined?: boolean; message?: string }>(
    '/api/student/classes/join-link', { token, studentId }, '加入班级',
  )
  if (r.kind === 'success' && r.data.success) {
    return {
      classId: r.data.classId || '', className: r.data.className || '',
      status: r.data.status || 'active', backfilled: r.data.backfilled || 0,
      alreadyJoined: !!r.data.alreadyJoined,
    }
  }
  throw new Error(r.kind === 'fallback' ? r.reason : (r.data.message || '入班失败'))
}

/** 我的班级列表 */
export async function fetchMyClasses(studentId: string): Promise<MyClass[]> {
  const r = await postApiJson<{ success: boolean; items?: MyClass[]; message?: string }>(
    `/api/student/classes/my?studentId=${encodeURIComponent(studentId)}`,
    null, '我的班级', { method: 'GET', timeoutMs: 30_000 },
  )
  if (r.kind === 'success' && r.data.success) return r.data.items || []
  return []
}
