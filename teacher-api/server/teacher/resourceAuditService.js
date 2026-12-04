/**
 * UGC 资源 AI 自动初审引擎（豆包 Vision · 第一道安检门）
 *
 * 流程：上传落盘 → 取前 3 页转图片 → 视觉大模型鉴水印/Logo/二维码
 *   [PASS]  → status=approved, badge='AI 安全认证', audit_status='pass'
 *   [REJECT]→ status=rejected_by_ai, audit_reason=原因, audit_status='reject'
 *   异常/无法解析 → status 保持 pending + audit_status='manual'，转人工后台
 *
 * 安全原则：宁可转人工，绝不因 AI 故障误放行。
 * 双目录可移植：server/teacher/ 与 teacher-api/server/teacher/ 同一份代码。
 */
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const SYSTEM_PROMPT =
  '你是一个教育资料审核员，请检查图中是否包含第三方平台水印（如学科网、百度文库）、其他机构的商业 Logo、或违规二维码。' +
  '如果有，请返回 `[REJECT] + 原因`；如果没有，返回 `[PASS]`。'

const USER_PROMPT =
  '请逐张检查上传资料的前几页图片。只输出一行结论，不要输出其它解释：\n' +
  '1) 发现第三方平台水印（学科网、百度文库、菁优网、21世纪教育网等）、其他机构商业 Logo、违规二维码或引流联系方式 → `[REJECT] 具体原因`\n' +
  '2) 均未发现 → `[PASS]`\n' +
  '注意：题目正文里出现的普通网址/公式不算违规，只判断水印、商业 Logo 和违规二维码。'

const MAX_PAGES = 3
const AUDIT_TIMEOUT_MS = 60_000

/** 按魔数判定，绝不信任扩展名 */
function detectKind(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return 'unknown'
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf'
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image'
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image'
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'image'
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image'
  return 'unknown'
}

function safeFileName(fileUrl) {
  const name = path.basename(String(fileUrl || ''))
  if (!name || name === '.' || name === '..' || name.includes('..') || name.includes('/') || name.includes('\\')) return null
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name)) return null
  return name
}

/** 把后端结论归一为 pass / reject / manual（带原因） */
export function parseAuditVerdict(raw) {
  const text = String(raw || '').trim()
  const upper = text.toUpperCase()
  if (upper.includes('[REJECT]')) {
    const idx = upper.indexOf('[REJECT]')
    const reason = text.slice(idx + '[REJECT]'.length)
      .replace(/^[\s:：,，\-—]+/, '')
      .replace(/\[PASS\]/gi, '')
      .trim()
      .slice(0, 300)
    return { verdict: 'reject', reason: reason || 'AI 检测到疑似水印 / 商业 Logo / 违规二维码' }
  }
  if (upper.includes('[PASS]')) return { verdict: 'pass', reason: '' }
  return { verdict: 'manual', reason: 'AI 返回格式无法识别，已转人工审核' }
}

/**
 * 对单个资源执行 AI 初审（不抛异常；失败一律转人工）
 * @returns {{verdict:'pass'|'reject'|'manual', reason:string, model:string, pages:number}}
 */
export async function auditResourceById(resourceId, options = {}) {
  const uploadDir = options.uploadDir || process.env.RESOURCE_UPLOAD_DIR || '/var/teacher-api/resource-files'
  const store = await import('./resourceStore.js')
  const meta = await store.getResourceMeta(resourceId)
  if (!meta) return { verdict: 'manual', reason: '资源不存在', model: '', pages: 0 }

  const name = safeFileName(meta.fileUrl)
  if (!name) return { verdict: 'manual', reason: '资源文件路径非法', model: '', pages: 0 }

  try {
    await store.updateResourceAudit(resourceId, { auditStatus: 'processing' })
  } catch { /* 状态更新失败不阻断审核 */ }

  try {
    const mock = String(process.env.RESOURCE_AUDIT_MOCK || '').toLowerCase()
    let verdictResult
    let model = 'mock'
    let pages = 0

    if (mock === 'pass' || mock === 'reject') {
      verdictResult = mock === 'pass'
        ? { verdict: 'pass', reason: '' }
        : { verdict: 'reject', reason: '（测试模式）检测到第三方平台水印' }
    } else {
      const buf = await readFile(path.resolve(uploadDir, name))
      const kind = detectKind(buf)
      let images = []

      if (kind === 'pdf') {
        const { pdfBufferToImages } = await import(new URL('../student/pdfToImages.js', import.meta.url).href)
        images = await pdfBufferToImages(buf, { scale: 1.5, maxPages: MAX_PAGES, mimeType: 'image/png' })
      } else if (kind === 'image') {
        images = [{ base64: buf.toString('base64'), mimeType: 'image/png', name, width: 0, height: 0 }]
      } else {
        // DOC/DOCX/PPT/ZIP 等无法零成本转图 → 转人工，不误放行
        const r = { verdict: 'manual', reason: `文件类型（${meta.fileType || kind}）暂不支持 AI 视觉初审，已转人工审核`, model: '', pages: 0 }
        await store.updateResourceAudit(resourceId, { auditStatus: 'manual', auditReason: r.reason }).catch(() => {})
        return r
      }

      pages = images.length
      if (!pages) throw new Error('未能从文件中提取任何图片')

      const { callDoubaoVisionMultiAI, getDoubaoVisionModelId } =
        await import(new URL('../doubaoClient.js', import.meta.url).href)
      model = getDoubaoVisionModelId() || 'doubao-vision'
      const raw = await callDoubaoVisionMultiAI(
        SYSTEM_PROMPT,
        USER_PROMPT,
        images.map((im, i) => ({ base64: im.base64, mimeType: im.mimeType, label: `第 ${i + 1} 页` })),
        { maxTokens: 512, temperature: 0, label: 'UGC-Resource-Audit', timeoutMs: AUDIT_TIMEOUT_MS },
      )
      verdictResult = parseAuditVerdict(raw)
    }

    const result = { ...verdictResult, model, pages }
    if (result.verdict === 'pass') {
      await store.updateResourceAudit(resourceId, {
        status: 'approved',
        auditStatus: 'pass',
        auditReason: '',
        auditModel: model,
        badge: meta.badge || 'AI 安全认证',
      })
    } else if (result.verdict === 'reject') {
      await store.updateResourceAudit(resourceId, {
        status: 'rejected_by_ai',
        auditStatus: 'reject',
        auditReason: result.reason,
        auditModel: model,
      })
    } else {
      await store.updateResourceAudit(resourceId, {
        auditStatus: 'manual', auditReason: result.reason, auditModel: model,
      })
    }
    console.log(`[resource-audit] ${resourceId} → ${result.verdict} (${pages} 页, ${model})`)
    return result
  } catch (e) {
    const reason = `AI 初审失败，已转人工审核：${e instanceof Error ? e.message : String(e)}`.slice(0, 300)
    await store.updateResourceAudit(resourceId, { auditStatus: 'manual', auditReason: reason }).catch(() => {})
    console.error('[resource-audit]', reason)
    return { verdict: 'manual', reason, model: '', pages: 0 }
  }
}

/** 上传后异步触发，不阻塞上传响应；失败只记日志 */
export function fireAndForgetAudit(resourceId, uploadDir) {
  void auditResourceById(resourceId, { uploadDir }).catch((e) => {
    console.error('[resource-audit] 后台任务异常:', e)
  })
}
