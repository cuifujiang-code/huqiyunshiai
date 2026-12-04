/**
 * api/paper/diagnoseEval.js —— POST /api/paper/diagnose/eval
 *
 * 评测批量入口（服务令牌）：
 *   Header: x-eval-token: <PAPER_EVAL_TOKEN>  或 Authorization: Bearer <token>
 *   Body: {"items":[{"id","stem","standardAnswer","studentProcess","steps?","fullScore?"}]}
 * 限制：并发 ≤3、单题超时 30s、items ≤50、每 token/IP 每分钟 ≤30 请求。
 * 白名单路径（免登录）但必须通过服务令牌。
 */
import { checkEvalRate, runEvalBatch } from '../../server/paperTools/evalBatchRunner.js'

function tokenOf(req) {
  const h = String(req.headers?.['x-eval-token'] || '').trim()
  if (h) return h
  const a = String(req.headers?.authorization || '')
  if (a.startsWith('Bearer ')) return a.slice(7).trim()
  return ''
}

export default async function paperDiagnoseEvalHandler(req, res) {
  try {
    if ((req.method || 'GET').toUpperCase() !== 'POST') {
      return res.status(405).json({ success: false, message: 'Method not allowed' })
    }
    const expected = String(process.env.PAPER_EVAL_TOKEN || '').trim()
    if (!expected) return res.status(503).json({ success: false, message: '评测入口未配置（PAPER_EVAL_TOKEN）' })
    if (tokenOf(req) !== expected) {
      return res.status(401).json({ success: false, code: 'INVALID_EVAL_TOKEN', message: '评测服务令牌无效' })
    }
    const key = String(req.headers?.['x-forwarded-for'] || req.ip || 'eval') + ':' + expected.slice(0, 8)
    const rate = checkEvalRate(key)
    if (!rate.ok) {
      res.setHeader('Retry-After', String(rate.retryAfterSec || 60))
      return res.status(429).json({ success: false, message: '评测请求过频，稍后重试', retryAfterSec: rate.retryAfterSec || 60 })
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const items = body.items || body.records || []
    const out = await runEvalBatch(items, { concurrency: body.concurrency })
    return res.status(200).json({ success: true, ...out, generatedAt: new Date().toISOString() })
  } catch (e) {
    console.error('[paper/diagnose/eval]', e)
    return res.status(500).json({ success: false, message: String(e?.message || e).slice(0, 300) })
  }
}
