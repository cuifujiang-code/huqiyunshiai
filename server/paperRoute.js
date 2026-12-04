/**
 * 试题试卷 API 路由
 */
import { isSupabaseAdminConfigured } from './supabaseAdmin.js'
import * as paperStore from './teacher/paperStore.js'
import { registerDocxPreviewRoutes } from './paperDocxPreview.js'

function requireUser(body, query) {
  const userId = body?.userId?.trim() || body?.teacherId?.trim() || query?.userId?.trim() || query?.teacherId?.trim()
  if (!userId) throw new Error('缺少 userId')
  return userId
}

function notConfigured(res) {
  return res.status(503).json({ success: false, message: '请配置 Supabase 环境变量' })
}

export function registerPaperRoutes(app) {
  app.get('/api/papers/categories', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const categories = await paperStore.listCategories(req.query)
      res.json({ success: true, categories, subjects: ['语文', '数学', '英语', '物理', '化学', '生物', '历史', '地理'] })
    } catch (e) {
      res.status(500).json({ success: false, message: e.message })
    }
  })

  app.get('/api/papers', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = req.query.userId || req.query.teacherId || ''
      const result = await paperStore.listPapers(userId, req.query)
      res.json({ success: true, ...result })
    } catch (e) {
      res.status(500).json({ success: false, message: e.message })
    }
  })

  app.get('/api/papers/collection', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = requireUser({}, req.query)
      const items = await paperStore.listCollection(userId)
      res.json({ success: true, items })
    } catch (e) {
      res.status(400).json({ success: false, message: e.message })
    }
  })

  app.get('/api/papers/:id', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = req.query.userId || req.query.teacherId || ''
      const paper = await paperStore.getPaperById(req.params.id, userId)
      if (!paper) return res.status(404).json({ success: false, message: '试卷不存在' })
      await paperStore.incrementView(req.params.id)
      res.json({ success: true, paper })
    } catch (e) {
      res.status(500).json({ success: false, message: e.message })
    }
  })

  app.post('/api/papers', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = requireUser(req.body, req.query)
      const { fileBase64, fileName, ...meta } = req.body
      const paper = await paperStore.createPaper(userId, meta, fileBase64, fileName)
      res.json({ success: true, paper })
    } catch (e) {
      res.status(400).json({ success: false, message: e.message })
    }
  })

  app.put('/api/papers/:id', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = requireUser(req.body, req.query)
      const paper = await paperStore.updatePaper(userId, req.params.id, req.body)
      res.json({ success: true, paper })
    } catch (e) {
      res.status(400).json({ success: false, message: e.message })
    }
  })

  app.delete('/api/papers/:id', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = requireUser(req.body, req.query)
      await paperStore.deletePaper(userId, req.params.id)
      res.json({ success: true })
    } catch (e) {
      res.status(400).json({ success: false, message: e.message })
    }
  })

  app.post('/api/papers/batch-delete', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = requireUser(req.body, req.query)
      await paperStore.batchDeletePapers(userId, req.body.ids ?? [])
      res.json({ success: true })
    } catch (e) {
      res.status(400).json({ success: false, message: e.message })
    }
  })

  app.post('/api/papers/:id/collect', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = requireUser(req.body, req.query)
      await paperStore.toggleCollection(userId, req.params.id, req.body.collect !== false)
      res.json({ success: true })
    } catch (e) {
      res.status(400).json({ success: false, message: e.message })
    }
  })

  // DOCX 在线预览（服务端渲染公式，避免浏览器端 MathType WMF 显示不出来）
  registerDocxPreviewRoutes(app)

  app.post('/api/papers/:id/download', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    try {
      const userId = req.body?.userId || req.query.userId || ''
      // 商业闭环：单份真题下载扣 1 积分
      const { enforceCredits } = await import('./teacher/walletGuard.js')
      if (!(await enforceCredits(req, res, 'paper_download_single', userId))) return
      const paper = await paperStore.getPaperById(req.params.id, userId)
      if (!paper) return res.status(404).json({ success: false, message: '试卷不存在' })
      await paperStore.incrementDownload(req.params.id)
      res.json({ success: true, url: paper.file_url, fileName: paper.title })
    } catch (e) {
      res.status(500).json({ success: false, message: e.message })
    }
  })

  /**
   * ★ 按参数真实重生成试卷（答案位置 / 解析 / 视频二维码 / 纸张 / PDF·Word）
   * 权威扣费在服务端：paper_custom_export 每次必扣 5 积分，失败自动原路退款。
   */
  app.post('/api/papers/:id/export-custom', async (req, res) => {
    if (!isSupabaseAdminConfigured()) return notConfigured(res)
    let charge = null
    let userId = ''
    try {
      userId = String(req.body?.userId || req.query.userId || '')
      const { enforceCredits, withRefund } = await import('./teacher/walletGuard.js')
      charge = await enforceCredits(req, res, 'paper_custom_export', userId)
      if (!charge) return

      const b = req.body || {}
      const answerPosition = ['after', 'end', 'none'].includes(b.answerPosition) ? b.answerPosition : 'after'
      const paperSize = String(b.paperSize).toUpperCase() === 'A3' ? 'A3' : 'A4'
      const includeAnalysis = b.includeAnalysis === true || b.includeAnalysis === '1'
      const includeQrcode = b.includeQrcode === true || b.includeQrcode === '1'
      const format = String(b.format || 'pdf').toLowerCase() === 'docx' ? 'docx' : 'pdf'

      const paper = await paperStore.getPaperById(req.params.id, userId)
      if (!paper) throw new Error('试卷不存在')

      // 从 tags 里的 sha256 标记定位 questions JSON（与上传脚本命名一致）
      let tags = paper.tags
      if (typeof tags === 'string') { try { tags = JSON.parse(tags) } catch { tags = [] } }
      const shaTag = (Array.isArray(tags) ? tags : []).find((t) => String(t).startsWith('sha256:'))
      const hashFromUrl = String(paper.file_url || '').match(/clean_([a-f0-9]{16})\.pdf/i)?.[1]
      const hash16 = String(shaTag || '').replace('sha256:', '') || hashFromUrl || ''
      if (!hash16) throw new Error('该试卷缺少结构化骨架标识，无法定制生成')

      const { readFile } = await import('node:fs/promises')
      const jsonPath = `/var/teacher-api/storage/exam-papers/json/clean_${hash16}.json`
      let data
      try {
        data = JSON.parse(await readFile(jsonPath, 'utf8'))
      } catch {
        throw new Error('该试卷的结构化骨架尚未上传，请联系管理员补齐后再定制导出')
      }
      const questions = Array.isArray(data.questions) ? data.questions : []
      if (!questions.length) throw new Error('该试卷的结构化题目为空，无法定制生成')

      const modUrlA = new URL('./paperTools/customPaperExport.js', import.meta.url)
      const modUrlB = new URL('../teacher-api/server/paperTools/customPaperExport.js', import.meta.url)
      let mod
      try { mod = await import(modUrlA.href) } catch { mod = await import(modUrlB.href) }

      const result = await withRefund({
        charge,
        userId,
        actionFn: () => mod.buildCustomPaperExport({
          questions,
          title: data.title || paper.title,
          answerPosition,
          includeAnalysis,
          includeQrcode,
          paperSize,
          format,
        }),
      })

      await paperStore.incrementDownload(req.params.id)
      const safeName = String(paper.title || '试卷').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)
      const isDocx = format === 'docx'
      res.setHeader('Content-Type', isDocx
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : 'application/pdf')
      res.setHeader('Content-Disposition',
        `attachment; filename="export.pdf"; filename*=UTF-8''${encodeURIComponent(safeName + (isDocx ? '.docx' : '.pdf'))}`)
      res.setHeader('Content-Length', String(result.buffer.length))
      res.setHeader('X-Charge-Amount', String(charge.amount ?? 5))
      res.setHeader('X-Charge-Free', charge.free ? '1' : '0')
      res.setHeader('X-Export-Questions', String(result.stats.questionCount))
      res.setHeader('X-Export-Qrcode', String(result.stats.qrCount))
      return res.end(result.buffer)
    } catch (e) {
      if (charge) {
        try {
          const { refundByConsumeRef } = await import('./teacher/walletStore.js')
          await refundByConsumeRef({ userId, consumeRefId: charge.refId })
        } catch (refundErr) {
          console.error('[export-custom] 退款失败，需人工介入:', refundErr?.message || refundErr)
        }
      }
      if (!res.headersSent) {
        res.status(500).json({ success: false, message: e?.message || '定制导出失败' })
      }
    }
  })
}
