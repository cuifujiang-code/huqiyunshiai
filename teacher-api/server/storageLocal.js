// server/storageLocal.js —— 本地磁盘对象存储（替代 Supabase Storage）
//
// 设计目标：
//   1) 保持与 supabaseAdmin.js 中 Storage 函数完全一致的返回签名（返回可访问 URL）
//   2) 文件落在服务器本地磁盘，数据完全不出境
//   3) 通过 nginx 的 /storage/ 路径对外提供访问（与 Supabase 公共桶行为一致）
//
// 目录结构：
//   /var/teacher-api/storage/exam-papers/<userId>/<hash>.<ext>
//   /var/teacher-api/storage/batch-exam-images/<batchId>/<hash>.<ext>

import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import { AsyncLocalStorage } from 'async_hooks'

const STORAGE_ROOT = process.env.LOCAL_STORAGE_ROOT || '/var/teacher-api/storage'
const PUBLIC_BASE = (process.env.PUBLIC_BASE_URL || 'https://huqiyunshiai.online').replace(/\/$/, '')
const MAX_BYTES = Number(process.env.STORAGE_MAX_BYTES || 104857600) // 100MB

/**
 * 请求上下文存储：让深层调用（如 createPaper → uploadPaperFile）无需逐层传参
 * 也能拿到「用户实际访问的域名 + 协议」，从而生成正确的 HTTPS 绝对地址。
 */
export const requestContext = new AsyncLocalStorage()

/**
 * 生成对外可访问的 storage URL 的基地址。
 * 优先级：AsyncLocalStorage 中的当前请求 → 显式传入的 req → PUBLIC_BASE_URL
 * 这样以后换域名无需改代码，也不会出现 http 混合内容被浏览器拦截的问题。
 */
export function resolvePublicBase(req) {
  try {
    const ctx = requestContext.getStore()
    const source = req || ctx || null
    const host = source?.headers?.host
    if (host && /^[\w.-]+(:\d+)?$/.test(String(host))) {
      const proto =
        String(source?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() ||
        (source?.protocol === 'https' ? 'https' : 'http')
      return proto + '://' + host
    }
  } catch (_) { /* 忽略，回退默认值 */ }
  return PUBLIC_BASE
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 路径安全：防止 ../ 穿越 */
function safeSegment(seg) {
  return String(seg || 'unknown')
    .normalize('NFKC')
    .replace(/[^\w\u4e00-\u9fa5.-]/g, '_')
    .replace(/_{2,}/g, '_')
    .slice(0, 120) || 'unknown'
}

function extOf(name) {
  const e = String(name || '').split('.').pop()
  return e && /^[A-Za-z0-9]{1,8}$/.test(e) ? e.toLowerCase() : 'bin'
}

function mimeOf(ext) {
  const m = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    txt: 'text/plain', json: 'application/json', zip: 'application/zip',
  }
  return m[ext] || 'application/octet-stream'
}

/** 写入文件，返回可访问 URL */
function writeFile(bucket, scope, buffer, originalName, req) {
  if (!buffer || !buffer.length) throw new Error('文件内容为空')
  if (buffer.length > MAX_BYTES) {
    throw new Error(`文件超过 ${Math.floor(MAX_BYTES / 1024 / 1024)}MB 限制`)
  }
  const ext = extOf(originalName)
  const hash = createHash('md5').update(buffer).digest('hex').substring(0, 16)
  const dir = ensureDir(path.join(STORAGE_ROOT, safeSegment(bucket), safeSegment(scope)))
  const filename = `${hash}.${ext}`
  const full = path.join(dir, filename)
  fs.writeFileSync(full, buffer)
  const base = resolvePublicBase(req)
  return {
    url: `${base}/storage/${safeSegment(bucket)}/${safeSegment(scope)}/${filename}`,
    path: full,
    size: buffer.length,
    mime: mimeOf(ext),
  }
}

// ---------- 对外导出的 Storage API（与 supabaseAdmin.js 签名一致） ----------

export function isStorageConfigured() {
  return true
}

export function ensurePaperBucket() {
  ensureDir(path.join(STORAGE_ROOT, 'exam-papers'))
  return Promise.resolve('exam-papers')
}

export function ensureBatchImagesBucket() {
  ensureDir(path.join(STORAGE_ROOT, 'batch-exam-images'))
  return Promise.resolve('batch-exam-images')
}

/**
 * 上传试卷文件
 * @param {string} userId
 * @param {string} fileName
 * @param {Buffer} buffer
 * @param {string} mime
 * @returns {Promise<string>} 可访问 URL
 */
export function uploadPaperFile(userId, fileName, buffer, mime, req) {
  const r = writeFile('exam-papers', userId, buffer, fileName, req)
  console.log(`[storageLocal] 试卷已存 ${r.path} (${r.size} bytes)`)
  return Promise.resolve(r.url)
}

/**
 * 上传题目图片
 * @param {string} teacherId
 * @param {Buffer} buffer
 * @param {string} mime
 * @param {string} fileName
 * @returns {Promise<string>} 可访问 URL
 */
export function uploadQuestionImage(teacherId, buffer, mime, fileName, req) {
  const r = writeFile('exam-papers', `images/${safeSegment(teacherId)}`, buffer, fileName, req)
  console.log(`[storageLocal] 题目图片已存 ${r.path} (${r.size} bytes)`)
  return Promise.resolve(r.url)
}

/**
 * 上传批量拆题图片
 * @param {string} batchId
 * @param {number} index
 * @param {Buffer} buffer
 * @param {string} mime
 * @param {string} kind  'formula' | 'image'
 * @returns {Promise<string>} 可访问 URL
 */
export function uploadBatchImage(batchId, index, buffer, mime, kind, req) {
  const r = writeFile('batch-exam-images', batchId, buffer, `${kind || 'img'}-${index}`, req)
  console.log(`[storageLocal] 批量图片已存 ${r.path} (${r.size} bytes)`)
  return Promise.resolve(r.url)
}

/** 读取文件（供 nginx 之外的直接读取场景） */
export function readLocalFile(relPath) {
  const safe = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '')
  const full = path.join(STORAGE_ROOT, safe)
  if (!full.startsWith(STORAGE_ROOT)) throw new Error('非法路径')
  if (!fs.existsSync(full)) return null
  return fs.readFileSync(full)
}

export function listLocalFiles(bucket) {
  const dir = path.join(STORAGE_ROOT, safeSegment(bucket))
  if (!fs.existsSync(dir)) return []
  const out = []
  const walk = (d, prefix) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(path.join(d, entry.name), rel)
      else {
        const st = fs.statSync(path.join(d, entry.name))
        out.push({ path: rel, size: st.size, mtime: st.mtime.toISOString() })
      }
    }
  }
  walk(dir, '')
  return out
}
