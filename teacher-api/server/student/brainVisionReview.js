/**
 * 主脑视觉复核队列 (Brain Vision Review Queue)
 * ================================================================
 * 用途：云端视觉模型（豆包/DeepSeek-VL）置信度低、或判为 needConfirm 时，
 *       把对应题目截图 + 权威材料写入异步复核队列；由 Workbuddy 主脑在会话中
 *       用真实多模态视觉逐题认读，回写权威结论，最终判卷结果合并后消除"待确认"。
 *
 * 设计原则（重要 · 架构边界）：
 *   - 主脑（Workbuddy）不是 7×24 常驻的同步 API，线上网页端无法"直接调用我"。
 *   - 因此做成【异步队列】：判卷即时返回 + 前端显示"AI 深度复核中..."；
 *     主脑在会话中消费队列（读图→认读→回写）；前端轮询到 done 后展示权威结论。
 *   - 软接入：所有入口 try/catch，队列失败不影响主判卷链路（刚稳定的线上验收优先保护）。
 *
 * 落盘：_reports/brain_vision_queue.jsonl（每行一个 review 记录）
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const QUEUE = process.env.BRAIN_VISION_QUEUE ||
  path.resolve(process.cwd(), '_reports', 'brain_vision_queue.jsonl')

function readAll() {
  try {
    if (!fs.existsSync(QUEUE)) return []
    return fs.readFileSync(QUEUE, 'utf-8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l) } catch { return null } })
      .filter(Boolean)
  } catch { return [] }
}

function writeAll(rows) {
  fs.mkdirSync(path.dirname(QUEUE), { recursive: true })
  const tmp = QUEUE + '.tmp'
  fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8')
  fs.replace ? fs.replace(tmp, QUEUE) : (fs.renameSync(tmp, QUEUE))
}

/**
 * 判卷后：把所有 needConfirm 题入队。
 * @param {string} paperKey 本卷唯一标识（userId+examName+时间戳）
 * @param {Array} rows 判卷结果行（含 qno/studentAnswer/confirmReason/needConfirm/standardAnswer）
 * @param {Array<object>} images [{qno, base64|path, mime}] 题目截图（可选，没有则只入队文本证据）
 * @returns {object} { reviewId, pendingCount, qnos }
 */
export function enqueueNeedConfirm(paperKey, rows = [], images = []) {
  const need = (rows || []).filter((r) => r.needConfirm === true)
  if (!need.length) return { reviewId: null, pendingCount: 0, qnos: [] }
  const reviewId = crypto.createHash('sha1')
    .update(`${paperKey}|${need.map((r) => r.qno || r.no).join(',')}|${Date.now()}`)
    .digest('hex').slice(0, 12)
  const imgByQno = new Map((images || []).map((im) => [String(im.qno ?? im.no), im]))

  const rec = {
    reviewId,
    paperKey,
    createdAt: new Date().toISOString(),
    status: 'pending',           // pending | reviewing | done
    // 保存原始判卷 rows 快照，供回写后前端拉取修正结果（含分数）
    rowsSnapshot: (rows || []).map((r) => ({
      qno: r.qno ?? r.no,
      needConfirm: r.needConfirm === true,
      studentAnswer: r.studentAnswer ?? '',
      correct: r.correct,
      score: r.score,
    })),
    items: need.map((r) => {
      const qno = String(r.qno ?? r.no ?? '')
      const im = imgByQno.get(qno)
      return {
        qno,
        stem: String(r.stem || r.question || ''),
        qtype: r.qtype || '',
        standardAnswer: String(r.standardAnswer ?? r.answer ?? ''),
        ocrEvidence: String(r.studentAnswer ?? r.ocrEvidence ?? ''),
        confirmReason: String(r.confirmReason || ''),
        image: im ? { path: im.path || null, base64: im.base64 || null, mime: im.mime || 'image/png' } : null,
        // 主脑回写位
        brainVerdict: null,
      }
    }),
  }
  const all = readAll()
  all.push(rec)
  writeAll(all)
  return { reviewId, pendingCount: need.length, qnos: rec.items.map((i) => i.qno) }
}

/** 主脑读取待复核队列（供 CLI / 会话消费） */
export function listQueue(status = 'pending') {
  const all = readAll()
  return status === 'all' ? all : all.filter((r) => r.status === status)
}

/** 主脑认读一道题后回写权威结论 */
export function setItemVerdict(reviewId, qno, verdict) {
  const all = readAll()
  const rec = all.find((r) => r.reviewId === reviewId)
  if (!rec) return { ok: false, error: 'reviewId not found' }
  const item = rec.items.find((i) => String(i.qno) === String(qno))
  if (!item) return { ok: false, error: 'qno not found' }
  item.brainVerdict = {
    studentAnswer: String(verdict.studentAnswer ?? ''),
    correct: verdict.correct === true,
    score: verdict.score ?? null,
    evidence: String(verdict.evidence || ''),   // 主脑亲眼所见的卷面证据
    reason: String(verdict.reason || ''),
    reviewedBy: 'workbuddy-brain',
    reviewedAt: new Date().toISOString(),
  }
  const done = rec.items.every((i) => i.brainVerdict)
  rec.status = done ? 'done' : 'reviewing'
  writeAll(all)
  return { ok: true, done, remaining: rec.items.filter((i) => !i.brainVerdict).length }
}

/**
 * 把主脑结论合并回判卷 rows，消除 needConfirm。
 * @returns {Array} 新 rows（原地语义不变，仅更新 needConfirm/score/studentAnswer + brainReview 标记）
 */
export function mergeVerdicts(rows = [], reviewId) {
  const rec = readAll().find((r) => r.reviewId === reviewId)
  if (!rec || rec.status !== 'done') return rows
  const byQno = new Map(rec.items.map((i) => [String(i.qno), i.brainVerdict]))
  return rows.map((r) => {
    const v = byQno.get(String(r.qno ?? r.no))
    if (!v) return r
    return {
      ...r,
      needConfirm: false,
      confirmReason: '',
      studentAnswer: v.studentAnswer || r.studentAnswer,
      correct: v.correct,
      score: v.score ?? r.score,
      brainReview: {
        evidence: v.evidence,
        reason: v.reason,
        reviewedBy: v.reviewedBy,
        reviewedAt: v.reviewedAt,
      },
    }
  })
}

/** 队列状态摘要（前端轮询用） */
export function queueSummary(reviewId) {
  const rec = readAll().find((r) => r.reviewId === reviewId)
  if (!rec) return { status: 'none', done: 0, total: 0 }
  const done = rec.items.filter((i) => i.brainVerdict).length
  return {
    status: rec.status,
    done,
    total: rec.items.length,
    reviewId: rec.reviewId,
  }
}

/**
 * 前端轮询：拉取复核后的权威结果（状态 + 修正后的 rows）。
 * 未完成时返回 status=pending/reviewing；完成后把主脑结论合并进 rows 快照。
 */
export function getReviewResult(reviewId) {
  const rec = readAll().find((r) => r.reviewId === reviewId)
  if (!rec) return { status: 'none', rows: [] }
  const summary = queueSummary(reviewId)
  // 逐题精修：即使队列仍在 reviewing，也把已完成题的权威结论合并返回，
  // 让前端能实时看到每题分数修正（而非等到全部复核完才一次性更新）。
  const byQno = new Map(rec.items.filter((i) => i.brainVerdict).map((i) => [String(i.qno), i.brainVerdict]))
  if (!byQno.size) return { ...summary, rows: [] }
  const rows = (rec.rowsSnapshot || []).map((r) => {
    const v = byQno.get(String(r.qno))
    if (!v) return r
    return {
      ...r,
      needConfirm: false,
      confirmReason: '',
      studentAnswer: v.studentAnswer || r.studentAnswer,
      correct: v.correct,
      score: v.score ?? r.score,
      brainReview: {
        evidence: v.evidence,
        reason: v.reason,
        reviewedBy: v.reviewedBy,
        reviewedAt: v.reviewedAt,
      },
    }
  })
  const corrected = rows.filter((r) => r.brainReview).length
  return { ...summary, rows, correctedCount: corrected }
}


// ---- CLI：主脑在会话中消费队列 ----
if (process.argv.includes('--list')) {
  const items = listQueue(process.argv.includes('--all') ? 'all' : 'pending')
  console.log(JSON.stringify(items, null, 2))
}
