/**
 * api/paper/diagnose.js —— POST /api/paper/diagnose
 *
 * 输入 JSON：
 *  {
 *    "stem": "题干",
 *    "standardAnswer": "标准答案",
 *    "studentProcess": "学生过程文本（可选，与 imageBase64 二选一）",
 *    "imageBase64": "学生答题区图片 base64（可选）",
 *    "mimeType": "image/png",
 *    "bbox": {"left":0,"top":0,"width":800,"height":600}   // 可选：VLM 切答题区
 *  }
 * 输出：{ success:true, correct, error_cause, basis, confidence, student_process_text, ocr_used }
 */
import { diagnoseQuestion } from '../../server/paperTools/diagnoseService.js'
import { recordPipelineRun } from '../../server/agent/pipelineMetrics.js'

export default async function paperDiagnoseHandler(req, res) {
  const t0 = Date.now()
  try {
    if ((req.method || 'GET').toUpperCase() !== 'POST') {
      return res.status(405).json({ success: false, message: 'Method not allowed' })
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const result = await diagnoseQuestion({
      stem: body.stem,
      standardAnswer: body.standardAnswer || body.answer,
      studentProcess: body.studentProcess,
      imageBase64: body.imageBase64,
      mimeType: body.mimeType,
      bbox: body.bbox,
      steps: body.steps,
      fullScore: body.fullScore,
      maxTokens: body.maxTokens,
    })
    try {
      recordPipelineRun('diagnose', {
        ok: true, durationMs: Date.now() - t0,
        selfCheck: {
          correct: result?.correct ?? null,
          mainCause: result?.mainCause ?? null,
          strength: result?.strength?.code ?? null,
          undetermined: result?.undetermined === true || result?.answer_unreadable === true,
        },
      })
    } catch { /* noop */ }
    return res.status(200).json({ success: true, ...result })
  } catch (e) {
    console.error('[paper/diagnose]', e)
    try {
      recordPipelineRun('diagnose', { ok: false, durationMs: Date.now() - t0, reason: String(e?.message || e).slice(0, 180) })
    } catch { /* noop */ }
    return res.status(500).json({ success: false, message: String(e?.message || e).slice(0, 300) })
  }
}
