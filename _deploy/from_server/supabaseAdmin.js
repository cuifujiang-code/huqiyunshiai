// supabaseAdmin.js —— 双后端切换器
//
// 设计目标：
//   1) 现有 21 个调用方（server/*.js, api/*.js）一行都不用改
//   2) 通过环境变量 DB_BACKEND 在「本地 PostgreSQL」与「远端 Supabase」之间切换
//   3) 补齐历史上缺失的导出（isSupabaseAdminConfigured / ensurePaperBucket 等），
//      修复因导出缺失导致的 15 个模块加载失败
//
// 切换方式（.env）：
//   DB_BACKEND=local     → 使用本机 PostgreSQL (127.0.0.1:5432/teacherapi)，数据不出境
//   DB_BACKEND=supabase  → 使用远端 Supabase（保留回滚能力）

import { createClient } from '@supabase/supabase-js'
import { createHash } from 'crypto'

// ---------------- 远端 Supabase 实现 ----------------

export function getSupabaseUrl() {
  return process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
}

export function getServiceRoleKey() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || ''
}

function createRemoteClient() {
  const url = getSupabaseUrl()
  const key = getServiceRoleKey()
  if (!url || !key) {
    console.warn('[supabaseAdmin] SUPABASE_URL 或 SERVICE_ROLE_KEY 未设置')
    return null
  }
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
    realtime: false,
  })
}

// ---------------- 本地 PostgreSQL 实现（延迟加载） ----------------

let _local = null

async function ensureLocal() {
  if (_local) return _local
  const mod = await import('./supabaseLocal.js')
  _local = mod
  return mod
}

/**
 * 预加载本地兼容层。必须在 server 启动时调用一次，
 * 之后所有同步的 getSupabaseAdmin() 调用都能拿到 client。
 */
export async function preloadLocalBackend() {
  if (!useLocal()) return null
  const mod = await ensureLocal()
  const client = mod.createServiceRoleClient()
  console.log('[supabaseAdmin] ✅ 本地 PostgreSQL 后端已加载')
  return client
}

// ---------------- 开关 ----------------

export function useLocalBackend() {
  return (process.env.DB_BACKEND || '').toLowerCase() === 'local'
}

function useLocal() {
  return useLocalBackend()
}

// ---------------- 统一入口 ----------------

export function createServiceRoleClient() {
  if (useLocal()) {
    if (!_local) {
      console.warn('[supabaseAdmin] 本地后端尚未预加载，请确认 server 启动时调用了 preloadLocalBackend()')
      return null
    }
    return _local.createServiceRoleClient()
  }
  return createRemoteClient()
}

export function getSupabaseAdmin() {
  return createServiceRoleClient()
}

export function getSupabaseAdminOrThrow() {
  const client = getSupabaseAdmin()
  if (!client) throw new Error('Supabase 管理员客户端未配置')
  return client
}

export function isSupabaseAdminConfigured() {
  if (useLocal()) return true
  return Boolean(getSupabaseUrl() && getServiceRoleKey())
}

// ---------------- 文件名工具 ----------------

export function normalizeFilename(filename) {
  const safe = filename
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '')
    .substring(0, 240)
  return safe || 'file'
}

export function hashFileName(originalName) {
  const ext = originalName.split('.').pop() || 'bin'
  const hash = createHash('md5').update(originalName + Date.now()).digest('hex').substring(0, 12)
  return `${hash}.${ext}`
}

// ---------------- Storage ----------------
// 本地 PG 模式没有对象存储，返回明确的错误而不是静默失败。
// 试卷/图片上传走本地磁盘兜底（见 server/paperStore.local.js 说明）。

// 本地磁盘存储实现（延迟加载，避免非 local 模式时加载 fs 模块）
let _storage = null
async function storageMod() {
  if (!_storage) _storage = await import('./storageLocal.js')
  return _storage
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
  return Number(process.env.PAPER_MAX_BYTES || 52428800)
}

export async function ensurePaperBucket() {
  if (useLocal()) {
    const m = await storageMod()
    return m.ensurePaperBucket()
  }
  return 'exam-papers'
}

export async function ensureBatchImagesBucket() {
  if (useLocal()) {
    const m = await storageMod()
    return m.ensureBatchImagesBucket()
  }
  return 'batch-exam-images'
}

export async function uploadPaperFile(userId, fileName, buffer, mime, req) {
  if (useLocal()) {
    const m = await storageMod()
    return m.uploadPaperFile(userId, fileName, buffer, mime, req)
  }
  throw new Error('[supabase 模式] 请使用 supabase-js storage API')
}

export async function uploadQuestionImage(teacherId, buffer, mime, fileName, req) {
  if (useLocal()) {
    const m = await storageMod()
    return m.uploadQuestionImage(teacherId, buffer, mime, fileName, req)
  }
  throw new Error('[supabase 模式] 请使用 supabase-js storage API')
}

export async function uploadBatchImage(batchId, index, buffer, mime, kind, req) {
  if (useLocal()) {
    const m = await storageMod()
    return m.uploadBatchImage(batchId, index, buffer, mime, kind, req)
  }
  throw new Error('[supabase 模式] 请使用 supabase-js storage API')
}
