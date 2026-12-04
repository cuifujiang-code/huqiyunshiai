// supabaseAdmin.js —— 纯本地后端统一入口（合规版，2026-11-27）
//
// 合规红线：本模块 **不引入 @supabase/supabase-js，不读取任何云端 URL / Key，
// 不提供任何远端切换开关**。所有数据库访问走本地 PostgreSQL（supabaseLocal.js），
// 所有文件访问走本地磁盘（storageLocal.js，由 nginx /storage/ 对外提供）。
//
// 保留原有导出名称，是为了让 50+ 个历史调用方无需改动；
// 但底层实现已经不允许被环境变量切回境外节点。

import { createHash } from 'crypto'
import * as local from './supabaseLocal.js'
import * as storage from './storageLocal.js'

/** 兼容旧调用方：返回的是本地 PG 连接串，不是云端地址 */
export function getSupabaseUrl() {
  return 'postgresql://127.0.0.1:5432/teacherapi'
}

/** 兼容旧调用方：本地服务角色标识，不含任何云端密钥 */
export function getServiceRoleKey() {
  return 'local_pg_service_role'
}

/** 恒为 true —— 不再提供 DB_BACKEND=supabase 回退开关 */
export function useLocalBackend() {
  return true
}

/** 启动预加载钩子：本地实现同步即可用，保留以兼容 server.js */
export async function preloadLocalBackend() {
  const client = local.createServiceRoleClient()
  console.log('[supabaseAdmin] ✅ 本地 PostgreSQL + 本地磁盘存储已加载（无云端依赖）')
  return client
}

export function createServiceRoleClient() {
  return local.createServiceRoleClient()
}

export function getSupabaseAdmin() {
  return local.getSupabaseAdmin()
}

export function getSupabaseAdminOrThrow() {
  const client = getSupabaseAdmin()
  if (!client) throw new Error('本地 PostgreSQL 客户端不可用')
  return client
}

export function isSupabaseAdminConfigured() {
  return true
}

export function normalizeFilename(filename) {
  const safe = String(filename || 'file')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '')
    .substring(0, 240)
  return safe || 'file'
}

export function hashFileName(originalName) {
  const ext = String(originalName || 'file').split('.').pop() || 'bin'
  const hash = createHash('md5').update(String(originalName) + Date.now()).digest('hex').substring(0, 12)
  return `${hash}.${ext}`
}

// ---------------- 本地磁盘存储（签名与旧版一致） ----------------

export function isStorageConfigured() {
  return true
}

export function isSupabaseStorageConfigured() {
  return true
}

export function getBatchImagesBucket() {
  return 'batch-exam-images'
}

export function getPaperBucket() {
  return 'exam-papers'
}

export function getPaperMaxBytes() {
  return storage.isStorageConfigured()
    ? Number(process.env.PAPER_MAX_BYTES || 52428800)
    : 0
}

export function ensurePaperBucket() {
  return storage.ensurePaperBucket()
}

export function ensureBatchImagesBucket() {
  return storage.ensureBatchImagesBucket()
}

export function uploadPaperFile(userId, fileName, buffer, mime, req) {
  return storage.uploadPaperFile(userId, fileName, buffer, mime, req)
}

export function uploadQuestionImage(teacherId, buffer, mime, fileName, req) {
  return storage.uploadQuestionImage(teacherId, buffer, mime, fileName, req)
}

export function uploadQuestionBankImage(refName, buffer, mime, req) {
  return storage.uploadQuestionImage('question-bank', buffer, mime, String(refName || 'image.png'), req)
}

export function uploadBatchImage(batchId, index, buffer, mime, kind, req) {
  return storage.uploadBatchImage(batchId, index, buffer, mime, kind, req)
}

export function readLocalFile(relPath) {
  return storage.readLocalFile(relPath)
}

export function listLocalFiles(bucket) {
  return storage.listLocalFiles(bucket)
}

export { requestContext, resolvePublicBase } from './storageLocal.js'
