/**
 * autoFigureFill.js —— 导出前「无图题自动配图」
 * ================================================
 * 问题：组卷/题库导入的题，题干写着「如图」但库里没有图，
 *       导出后只剩一行「[⚠️ 图形缺失，请老师核对]」，等于交半成品。
 *
 * 做法：在渲染 PDF/Word 之前扫一遍 markdown，按题切块，
 *       对「提到如图/下图 + 块内没有任何图片标记」的题，
 *       把题干丢给 specRedraw 专家引擎推导出标准图形，插回该题末尾。
 *
 * ★ 2026-12-04 零妥协改造：
 *   这里不再直接调绘图引擎。每题统一走 MasterCommander（执行→QA→Fixer→再QA），
 *   只有视觉终审 PASS 的图才会插回卷面；未通过则在卷面留下醒目红色警告，
 *   并把任务号写入深度自愈队列，绝不把未经质检的图交给老师或学生。
 *
 * 边界（绝不拖垮出卷）：
 *   · 最多处理 maxCount 题（默认 6），每题硬超时 180s（含多轮 Vision QA）；
 *   · 单题失败写可见警告，不阻断整卷导出；
 *   · 非标准几何体（shape=none）视为失败，不硬塞示意图。
 */

const NEED_HINT = /(?:如\s*图|下\s*图|图\s*中|如图所示的|图\s*\d)/

/** 按「1. / 2.」题号把 markdown 切成题块（不破坏大题标题） */
function splitByQuestion(markdown) {
  const lines = String(markdown || '').split(/\r?\n/)
  const blocks = []
  let cur = null
  for (const line of lines) {
    const isNewQ = /^\s*\d{1,3}\s*[.．、]/.test(line)
    if (isNewQ) {
      if (cur) blocks.push(cur)
      cur = { startLine: line, lines: [line], hasFigure: false, qno: (line.match(/^\s*(\d{1,3})/) || [])[1] }
      continue
    }
    if (cur) {
      cur.lines.push(line)
      if (/\[\[FIG:|!\[|<img\s/i.test(line)) cur.hasFigure = true
    } else {
      blocks.push({ startLine: line, lines: [line], hasFigure: true, qno: null, preamble: true })
    }
  }
  if (cur) blocks.push(cur)
  return blocks
}

/**
 * @param {string} markdown
 * @param {object} opts { maxCount, timeoutMs, onProgress }
 * @returns {Promise<{ markdown:string, figures:Array, filled:Array, skipped:Array }>}
 */
export async function autoFillMissingFigures(markdown, opts = {}) {
  const maxCount = Number(opts.maxCount) || 6
  const timeoutMs = Number(opts.timeoutMs) || 180000
  const figures = []
  const filled = []
  const skipped = []
  const rejected = []

  let blocks
  try {
    blocks = splitByQuestion(markdown)
  } catch {
    return { markdown, figures, filled, skipped }
  }

  // 只挑「提了如图 + 块里没图 + 有实质题干」的
  const candidates = blocks.filter((b) => {
    if (b.preamble || b.hasFigure) return false
    const text = b.lines.join(' ')
    return NEED_HINT.test(text) && text.replace(/\s/g, '').length > 30
  })
  if (!candidates.length) {
    return { markdown, figures, filled, skipped }
  }

  let commander = null
  try {
    ({ commander } = await import('../agent/MasterCommander.js'))
  } catch (e) {
    return { markdown, figures, filled, skipped: [{ error: `主控自愈流水线不可用：${e?.message}` }], rejected: [] }
  }
  const userId = String(opts.userId || 'export')

  let n = 0
  for (const b of candidates) {
    if (n >= maxCount) { skipped.push({ qno: b.qno, reason: '超出单卷上限' }); continue }
    const stem = b.lines.join('\n').trim()
    const t0 = Date.now()
    try {
      opts.onProgress?.({ phase: 'auto-figure', qno: b.qno, index: n + 1, total: Math.min(candidates.length, maxCount) })
      const out = await Promise.race([
        commander.run({
          agentType: 'figure',
          caseId: `autofig-${userId}-${b.qno || n + 1}-${Date.now()}`,
          payload: { stem, caption: '' },
          expected: { stem },
          ctx: {
            userId, traceId: `autofig-${Date.now()}`,
            artifactDir: process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent',
            stepResults: {},
          },
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error(`视觉终审超时(${timeoutMs}ms)`)), timeoutMs)),
      ])
      const shape = out?.product?.spec?.shape
      if (out.status !== 'success' || !out.product?.dataUrl || out.qa?.verdict !== 'PASS' || !shape || shape === 'none') {
        const codes = (out?.qa?.issues || []).map((i) => i.code).join('、')
        const taskId = out?.taskId || '未分配'
        const reason = codes || String(out?.error || '视觉终审未通过').slice(0, 80)
        skipped.push({ qno: b.qno, reason, taskId })
        rejected.push({ qno: b.qno, reason, taskId, qaReport: out?.qa?.report || '' })
        // ★ 卷面必须可见：绝不静默塞图，也绝不留一个老师不知道的半成品
        let insertAt = b.lines.length
        while (insertAt > 0 && !String(b.lines[insertAt - 1] || '').trim()) insertAt--
        b.lines.splice(insertAt, 0,
          `> ⚠️ AI 配图未通过视觉终审，已转入深度自愈队列（任务号 ${taskId}）：${reason}。请老师核对后再出卷。`)
        continue
      }
      const id = `auto_${b.qno || n + 1}`
      figures.push({
        id, dataUrl: out.product.dataUrl, width: out.product.width, height: out.product.height,
        caption: `第${b.qno || ''}题图`, source: 'master-commander-qa', autoFilled: true,
        spec: out.product.spec, qaVerdict: out.qa.verdict, taskId: out.taskId,
      })
      // 插到该题最后一个非空行之后
      let insertAt = b.lines.length
      while (insertAt > 0 && !String(b.lines[insertAt - 1] || '').trim()) insertAt--
      b.lines.splice(insertAt, 0, `[[FIG:${id}]]`)
      b.hasFigure = true
      n++
      filled.push({ qno: b.qno, shape, taskId: out.taskId, qa: out.qa.verdict, ms: Date.now() - t0 })
      console.log('[autoFigureFill] 自动配图通过 QA', { qno: b.qno, shape, taskId: out.taskId, ms: Date.now() - t0 })
    } catch (e) {
      const reason = String(e?.message || e).slice(0, 100)
      skipped.push({ qno: b.qno, reason })
      rejected.push({ qno: b.qno, reason, taskId: '主控异常' })
      let insertAt = b.lines.length
      while (insertAt > 0 && !String(b.lines[insertAt - 1] || '').trim()) insertAt--
      b.lines.splice(insertAt, 0, `> ⚠️ AI 配图失败，已转入深度自愈队列：${reason}。请老师核对后再出卷。`)
      console.warn('[autoFigureFill] 自动配图未通过，标记卷面警告', { qno: b.qno, error: reason })
    }
  }

  const outMarkdown = blocks.map((b) => b.lines.join('\n')).join('\n')
  return { markdown: outMarkdown, figures, filled, skipped, rejected }
}

export default { autoFillMissingFigures }
