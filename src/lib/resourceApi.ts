/**
 * UGC 教研资源流转 API 封装
 * 对应后端 /api/resources/*（随钱包路由挂载，同源相对路径）
 */

export interface ResourceItem {
  id: string
  uploaderId: string
  title: string
  subject: string
  grade: string
  school: string
  tags: string[]
  fileType: string
  fileUrl: string
  fileSize: number
  previewUrl: string
  price: number
  status: 'pending' | 'ai_reviewing' | 'approved' | 'rejected_by_ai' | 'rejected'
  badge: string
  /** AI 初审状态：pending / processing / pass / reject / manual */
  auditStatus?: string
  /** AI 驳回原因（我的空间展示） */
  auditReason?: string
  auditModel?: string
  licenseAccepted?: boolean
  viewCount: number
  downloadCount: number
  createdAt: string
  updatedAt: string
  uploaderName?: string
  uploaderSchool?: string
}

export interface ResourceFilters {
  subject?: string
  grade?: string
  school?: string
  keyword?: string
  year?: string
  hasAnswer?: 'true' | ''
  sort?: 'latest' | 'views' | 'downloads'
  page?: number
  pageSize?: number
}

export interface CreatorStats {
  uploadCount: number
  downloadCount: number
  totalEarned: number
}

export interface CreatorEarning {
  id: string
  title: string
  price: number
  sellerShare: number
  platformFee: number
  isRepeat: boolean
  createdAt: string
}

export interface DownloadResult {
  price: number
  sellerShare: number
  platformFee: number
  repeat: boolean
  free: boolean
  balance?: number
  message: string
  resource: ResourceItem
  /** 后端签发的一次性鉴权下载 URL（5 分钟有效），绝不暴露静态文件路径 */
  downloadUrl: string
}

function parseJson(res: Response) {
  return res.json().catch(() => ({}))
}

function qs(params: Record<string, unknown>): string {
  const u = new URLSearchParams()
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '' && v !== false) u.set(k, String(v))
  })
  const s = u.toString()
  return s ? `?${s}` : ''
}

export async function fetchResources(filters: ResourceFilters) {
  const res = await fetch(`/api/resources${qs(filters as Record<string, unknown>)}`)
  const data = await parseJson(res)
  if (!res.ok || !data.success) throw new Error(data.message || '加载资源失败')
  return {
    items: (data.items || []) as ResourceItem[],
    total: Number(data.total || 0),
    page: Number(data.page || 1),
    pageSize: Number(data.pageSize || 12),
  }
}

export async function fetchResourceDetail(id: string) {
  const res = await fetch(`/api/resources/${encodeURIComponent(id)}`)
  const data = await parseJson(res)
  if (!res.ok || !data.success) throw new Error(data.message || '加载详情失败')
  return data.resource as ResourceItem
}

/** ★ IDOR 加固：所有需身份的请求统一携带 Bearer token（身份以服务端 token 为准） */
function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json', ...extra }
  try {
    const token = localStorage.getItem('huaqi.auth.token')
    if (token) h.Authorization = `Bearer ${token}`
  } catch { /* SSR / 隐私模式忽略 */ }
  return h
}

export async function fetchMyResources(userId: string, status?: string) {
  const res = await fetch(`/api/resources/mine${qs({ userId, status })}`, { headers: authHeaders() })
  const data = await parseJson(res)
  if (!res.ok || !data.success) throw new Error(data.message || '加载我的上传失败')
  return (data.items || []) as ResourceItem[]
}

export async function fetchCreatorStats(userId: string) {
  const res = await fetch(`/api/resources/creator-stats${qs({ userId })}`, { headers: authHeaders() })
  const data = await parseJson(res)
  if (!res.ok || !data.success) throw new Error(data.message || '加载创作者数据失败')
  return data.stats as CreatorStats
}

export async function fetchCreatorEarnings(userId: string, limit = 50) {
  const res = await fetch(`/api/resources/creator-earnings${qs({ userId, limit })}`, { headers: authHeaders() })
  const data = await parseJson(res)
  if (!res.ok || !data.success) throw new Error(data.message || '加载收益流水失败')
  return (data.items || []) as CreatorEarning[]
}

export async function uploadResource(userId: string, payload: Omit<ResourceItem, 'id' | 'uploaderId' | 'status' | 'viewCount' | 'downloadCount' | 'createdAt' | 'updatedAt'>) {
  const res = await fetch('/api/resources', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ ...payload, userId }),
  })
  const data = await parseJson(res)
  if (!res.ok || !data.success) {
    const err = new Error(data.message || '上传失败') as Error & { status?: number; code?: string }
    err.status = res.status
    err.code = data.code
    throw err
  }
  return data.resource as ResourceItem
}

/** 下载 + 分账；402 表示积分不足，后端不扣费。返回一次性鉴权下载 URL。 */
export async function downloadResource(userId: string, resourceId: string, refId: string): Promise<DownloadResult> {
  const res = await fetch(`/api/resources/${encodeURIComponent(resourceId)}/download`, {
    method: 'POST',
    headers: authHeaders({ 'x-wallet-ref': refId }),
    body: JSON.stringify({ userId, refId }),
  })
  const data = await parseJson(res)
  if (!res.ok || !data.success) {
    const err = new Error(data.message || '下载失败') as Error & { status?: number; code?: string; result?: unknown }
    err.status = res.status
    err.code = data.code
    err.result = data
    throw err
  }
  return data as DownloadResult
}

/**
 * 触发鉴权下载：直接 fetch 后端签名 URL，拿到文件流后用 Blob 落盘。
 * 不再使用 window.open(fileUrl)——静态路径已被 Nginx deny，且会绕过积分。
 */
export async function saveAuthorizedDownload(downloadUrl: string, fallbackName = 'resource'): Promise<void> {
  const res = await fetch(downloadUrl, { credentials: 'same-origin' })
  if (!res.ok) {
    const data = await parseJson(res)
    throw new Error(data.message || `下载失败（${res.status}）`)
  }
  // 从 Content-Disposition 里解析文件名（filename*=UTF-8''...）
  const cd = res.headers.get('Content-Disposition') || ''
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd)
  const fileName = m ? decodeURIComponent(m[1]) : fallbackName
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/** 管理端请求头：管理员 Bearer 登录态 + 可选服务端 Admin Token */
function adminHeaders(): Record<string, string> {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }
  const token = localStorage.getItem('huaqi.auth.token')
  if (token) h.Authorization = `Bearer ${token}`
  const adminToken = localStorage.getItem('resource_admin_token')
  if (adminToken) h['x-admin-token'] = adminToken
  return h
}

/** 管理端：全状态资源风控列表（需管理员登录态或 x-admin-token） */
export async function fetchAdminResources(params: {
  page?: number; pageSize?: number; status?: string; keyword?: string
} = {}) {
  const res = await fetch(`/api/resources/admin/list${qs(params as Record<string, unknown>)}`, {
    headers: adminHeaders(),
  })
  const data = await parseJson(res)
  if (!res.ok || !data.success) throw new Error(data.message || '加载资源风控列表失败')
  return {
    items: (data.items || []) as ResourceItem[],
    total: Number(data.total || 0),
    page: Number(data.page || 1),
    pageSize: Number(data.pageSize || 20),
  }
}

/** 管理端：一键驳回资源，后端全额退还买家积分 */
export async function rejectResource(resourceId: string, reason: string) {
  const res = await fetch(`/api/resources/${encodeURIComponent(resourceId)}/reject`, {
    method: 'POST',
    headers: adminHeaders(),
    body: JSON.stringify({ reason }),
  })
  const data = await parseJson(res)
  if (!res.ok || !data.success) throw new Error(data.message || '驳回失败')
  return data
}

/** 管理端：重跑 AI 初审（误判申诉 / 人工复核后） */
export async function rerunResourceAudit(resourceId: string) {
  const res = await fetch(`/api/resources/${encodeURIComponent(resourceId)}/audit`, {
    method: 'POST',
    headers: adminHeaders(),
  })
  const data = await parseJson(res)
  if (!res.ok) throw new Error(data.message || '重跑 AI 初审失败')
  return data
}

/** 下载凭证过期时，为已购资源换发新凭证（不重复扣分） */
export async function refreshDownloadUrl(userId: string, resourceId: string): Promise<string> {
  const res = await fetch('/api/resources/download-url', {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ userId, resourceId }),
  })
  const data = await parseJson(res)
  if (!res.ok || !data.success) throw new Error(data.message || '刷新下载链接失败')
  return data.downloadUrl as string
}

/** 上传阶段：读文件 → 传网络 → 完成 */
export type UploadPhase = 'reading' | 'uploading' | 'done'

/**
 * 图片高压缩：最大边不超过 2000px，输出 JPEG（质量 0.82）。
 * 非图片 / 小图原样返回，压缩失败也不阻断上传。
 */
export async function prepareUploadBlob(file: File): Promise<{ blob: Blob; fileName: string; compressed: boolean }> {
  const isImage = /^image\/(png|jpe?g|webp|bmp)$/i.test(file.type)
  if (!isImage) return { blob: file, fileName: file.name, compressed: false }
  try {
    const bitmap = await createImageBitmap(file)
    const maxSide = 2000
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    // 尺寸达标且本身不大 → 无需压缩
    if (scale >= 1 && file.size <= 1.5 * 1024 * 1024) {
      bitmap.close()
      return { blob: file, fileName: file.name, compressed: false }
    }
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) { bitmap.close(); return { blob: file, fileName: file.name, compressed: false } }
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('图片压缩失败'))), 'image/jpeg', 0.82)
    })
    const fileName = file.name.replace(/\.[^.]+$/, '') + '.jpg'
    return { blob, fileName, compressed: true }
  } catch {
    return { blob: file, fileName: file.name, compressed: false }
  }
}

/**
 * 流式上传（废弃 base64）：直接把 Blob 作为 XHR body 发送，元数据走请求头。
 * - 内存里只有一份 Blob，不再有 base64 字符串 + JSON 大串两份副本
 * - 进度条来自 xhr.upload.onprogress 的真实网络字节数，不再被 base64 膨胀 1.33 倍
 * - 用 XMLHttpRequest 而非 fetch —— fetch 没有 upload.onprogress
 */
export function uploadResourceFile(
  userId: string,
  file: File,
  meta: Record<string, unknown>,
  onProgress?: (percent: number, phase: UploadPhase) => void,
): Promise<ResourceItem> {
  return prepareUploadBlob(file).then(({ blob, fileName }) => new Promise<ResourceItem>((resolve, reject) => {
    onProgress?.(0, 'reading')
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/resources/upload-file')
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    const metaHeader = encodeURIComponent(JSON.stringify({
      ...meta, userId, fileName,
      licenseAccepted: meta.licenseAccepted ?? true,
      licenseText: meta.licenseText ?? '',
    }))
    xhr.setRequestHeader('x-resource-meta', metaHeader)
    // ★ IDOR 加固：上传必须携带 Bearer token
    try {
      const token = localStorage.getItem('huaqi.auth.token')
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`)
    } catch { /* 隐私模式忽略 */ }
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.min(Math.round((e.loaded / e.total) * 99), 99), 'uploading')
    }
    xhr.onload = () => {
      let data: { success?: boolean; resource?: ResourceItem; message?: string; code?: string } = {}
      try { data = JSON.parse(xhr.responseText) } catch { /* 响应非 JSON 时按失败处理 */ }
      if (xhr.status >= 200 && xhr.status < 300 && data.success && data.resource) {
        onProgress?.(100, 'done')
        resolve(data.resource)
      } else {
        const err = new Error(data.message || '文件上传失败') as Error & { status?: number; code?: string }
        err.status = xhr.status
        err.code = data.code
        reject(err)
      }
    }
    xhr.onerror = () => reject(new Error('网络异常，上传失败，请重试'))
    xhr.send(blob)
  }))
}
