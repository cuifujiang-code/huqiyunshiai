/**
 * 试卷分析报告模板：结构化结果 → Markdown + 版式参数
 *
 * 报告结构（按「单卷 → 对比 → 共性 → 整体」组织）：
 *   封面 / 目录（由 layout 参数交给导出服务渲染）
 *   第一部分  单卷诊断报告（每份试卷一份独立报告）
 *   第二部分  两卷对比分析
 *   第三部分  共性分析（共同薄弱点 / 共同错因）
 *   第四部分  整体诊断与提升方案
 *   附录      批改说明
 *
 * ⚠️ 表格里的公式含 | 时由导出服务统一转义（\lvert ... \rvert），这里不用管。
 */

const pct = (v) => (typeof v === 'number' && isFinite(v) ? `${Math.round(v * 100)}%` : '—')
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : '—')

/** Markdown 表格单元格里的 | 会破坏表格 → 转义 */
function cellText(s) {
  if (s === null || s === undefined) return '—'
  return String(s).replace(/\|/g, '\\|').replace(/\r?\n+/g, ' ').trim() || '—'
}

/**
 * 轻量数学表达式 LaTeX 化
 *
 * AI 批改返回的答案/点评多为纯文本（如 `√6`、`x²`、`π`），
 * 直接进 Word 只是普通字符。这里做**保守**转换，只碰明确是数学表达的模式，
 * 已有 `$...$` 的一律不动。
 */
function mathify(s) {
  if (s === null || s === undefined) return ''
  const orig = String(s)
  if (orig.includes('$')) return orig          // 已有 LaTeX，不动
  let t = orig
  // √(...) 或 √数字
  t = t.replace(/√\s*\(([^()]{1,40})\)/g, (_m, g) => `\\sqrt{${g}}`)
  t = t.replace(/√\s*([0-9]+(?:\.[0-9]+)?)/g, (_m, g) => `\\sqrt{${g}}`)
  // 字母/数字 + 上标（² ³ ¹）
  t = t.replace(/([A-Za-z0-9])([²³¹])/g, (_m, b, s2) => {
    const map = { '²': '2', '³': '3', '¹': '1' }
    return `${b}^{${map[s2]}}`
  })
  // 下标数字（如 a₁ → a_{1}）
  t = t.replace(/([A-Za-z])[₀₁₂₃₄₅₆₇₈₉]/g, (_m, b, sub) => {
    const map = { '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
                  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9' }
    return `${b}_{${map[sub]}}`
  })
  // π
  t = t.replace(/π/g, '\\pi')
  if (t !== orig && /[\\^_{}]/.test(t)) {
    return `$${t}$`
  }
  return t
}

/** 单元格：保留 LaTeX，转义竖线与换行 */
function cellMath(s) {
  const t = mathify(s)
  if (!t) return '—'
  return t.replace(/\|/g, '\\|').replace(/\r?\n+/g, ' ').trim() || '—'
}

/**
 * 规整 Markdown 表格
 * ⚠️ **绝不能删掉 `|---|---|` 分隔行** —— Pandoc 的 pipe_tables 靠它识别表格，
 *    删掉后表格会退化成「带竖线的普通文本行」（实测踩过）。
 */
function normalizeTable(md) {
  const lines = String(md || '').split('\n')
  const out = []
  for (const ln of lines) {
    const s = ln.trim()
    const isSep = /^\|?[\s|:-]+\|?$/.test(s) && s.includes('-') && s.includes('|')
    if (!isSep) { out.push(ln); continue }
    const prev = out[out.length - 1] || ''
    const ncol = prev.trim().startsWith('|')
      ? prev.trim().replace(/^\||\|$/g, '').split('|').length : 1
    out.push('|' + '---|'.repeat(Math.max(1, ncol)))
  }
  return out.join('\n')
}

/** 分页符（Pandoc raw openxml） */
const PAGE_BREAK = '\n```{=openxml}\n<w:p><w:r><w:br w:type="page"/></w:r></w:p>\n```\n'

function today() {
  const d = new Date()
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

/**
 * 把 AI 返回的诊断长文拆成可读条目
 * AI 的 diagnosis 常形如「首要问题：xxx。次要问题：yyy。跨卷共性薄弱点：zzz。」
 */
function splitDiagnosis(text) {
  const raw = String(text || '').trim()
  if (!raw) return []
  return raw
    .split(/(?=[一-龥]{2,8}：)/)
    .flatMap((seg) => seg.split(/[。；]/))
    .map((s) => s.trim())
    .filter((s) => s.length >= 4)
}

/** 诊断条目渲染（标签加粗） */
function renderDiagnosis(text) {
  const parts = splitDiagnosis(text)
  if (!parts.length) return ''
  const L = []
  for (const p of parts) {
    const m = p.match(/^([^：]{2,10})：(.*)$/)
    if (m) L.push(`**${m[1].trim()}**：${m[2].trim()}`)
    else L.push(p)
  }
  return L.join('\n')
}

/* ────────────────── 单卷：逐题点评 ────────────────── */

function buildReviewSection(paper) {
  const rows = paper.rows || []
  const wrong = rows.filter((r) => !r.correct || r.needConfirm)
  if (!wrong.length) {
    return '本卷全部作答正确，暂无错题需要点评。建议保持解题节奏，重点关注解答题的书写规范与压轴题的完整度。\n'
  }
  const lines = []
  for (const r of wrong) {
    const kp = r.knowledgePointStandard || r.knowledgePoint || r.gkTopicName || '—'
    const tag = r.needConfirm ? '（待确认）' : ''
    lines.push(`**第 ${r.no} 题**${tag}　知识点：${kp}${r.examineDirection ? `　考察方向：${r.examineDirection}` : ''}`)
    lines.push('')
    lines.push(`- 题型：${r.qtype || '—'}　满分：${r.fullScore ?? '—'}　得分：${r.score ?? 0}${r.lossNature ? `　失分性质：${r.lossNature}` : ''}`)
    if (r.errorTypeName) lines.push(`- 错因归类：${r.errorTypeName}`)
    if (r.studentAnswer) lines.push(`- 学生作答：${cellMath(r.studentAnswer)}`)
    if (r.standardAnswer) lines.push(`- 正确答案：${cellMath(r.standardAnswer)}`)
    if (r.correctParts?.length) {
      lines.push(`- 得分点命中：${r.correctParts.map((c) => (typeof c === 'string' ? c : c?.text || '')).filter(Boolean).join('；')}`)
    }
    if (r.missingParts?.length) {
      lines.push(`- 失分点：${r.missingParts.map((c) => (typeof c === 'string' ? c : c?.text || '')).filter(Boolean).join('；')}`)
    }
    if (r.comment) lines.push(`- AI 点评：${r.comment}`)
    if (Array.isArray(r.steps) && r.steps.length) {
      lines.push('- 参考解答要点：')
      r.steps.forEach((s, i) => {
        const t = typeof s === 'string' ? s : (s?.text || s?.content || '')
        if (t) lines.push(`  ${i + 1}. ${mathify(t)}`)
      })
    }
    lines.push('')
  }
  return lines.join('\n')
}

/* ────────────────── 单卷：本卷小结 ────────────────── */

function buildPaperSummaryBlock(paper) {
  const s = paper.summary || {}
  const rows = paper.rows || []
  const wrong = rows.filter((r) => !r.correct || r.needConfirm)
  const L = []
  L.push('**本卷诊断小结**')
  L.push('')
  L.push(`本卷得分 **${num(s.totalScore)} / ${num(s.fullScore)}**，得分率 **${pct(s.fullScore ? s.totalScore / s.fullScore : 0)}**，错题 **${s.wrongCount ?? wrong.length}** 道，待确认 **${s.needConfirmCount || 0}** 道。`)
  L.push('')
  const kps = (s.kpRank || []).slice(0, 3)
  if (kps.length) {
    L.push('- 主要失分知识点：' + kps.map((k) => `${k.knowledgePoint}（失 ${k.lostScore} 分）`).join('、'))
  }
  const errs = (s.errorRank || []).slice(0, 3)
  if (errs.length) {
    L.push('- 主要错因：' + errs.map((e) => `${e.name || e.code}（失 ${e.lostScore} 分）`).join('、'))
  }
  const diffs = (s.difficultyRank || s.diffRank || []).slice(0, 2)
  if (diffs.length) {
    L.push('- 难度表现：' + diffs.map((d) => `${d.level || d.difficulty || d.name}（失 ${d.lostScore} 分）`).join('、'))
  }
  L.push('')
  return L.join('\n')
}

/* ────────────────── 对比：知识点 ────────────────── */

function buildKpCompare(papers) {
  const map = new Map()
  papers.forEach((p, pi) => {
    for (const k of p.summary?.kpRank || []) {
      const key = k.knowledgePoint || '未分类'
      if (!map.has(key)) map.set(key, { name: key, lost: new Array(papers.length).fill(0), total: new Array(papers.length).fill(0) })
      const e = map.get(key)
      e.lost[pi] = k.lostScore || 0
      e.total[pi] = k.totalScore || k.fullScore || 0
    }
  })
  if (!map.size) return ''
  const rows = [...map.values()].sort((a, b) => {
    const sa = a.lost.reduce((x, y) => x + (y || 0), 0)
    const sb = b.lost.reduce((x, y) => x + (y || 0), 0)
    return sb - sa
  })
  const head = ['知识点', ...papers.map((p, i) => `试卷${i + 1} 失分`), '对比结论'].join(' | ')
  const L = [`| ${head} |`, '|---|---|---|---|']
  for (const r of rows) {
    let judge = '稳定'
    if (r.lost.length === 2) {
      const d = (r.lost[1] || 0) - (r.lost[0] || 0)
      if (d < 0) judge = '试卷2 有改善'
      else if (d > 0) judge = '试卷2 有退步'
      else judge = '两卷一致失分'
    } else {
      const total = r.lost.reduce((x, y) => x + (y || 0), 0)
      judge = total > 0 ? '需突破' : '掌握良好'
    }
    const cells = r.lost.map((v) => (v === undefined ? '—' : String(v)))
    L.push(`| ${cellText(r.name)} | ${cells.join(' | ')} | ${judge} |`)
  }
  return L.join('\n')
}

/* ────────────────── 对比：错因 ────────────────── */

function buildErrorCompare(papers) {
  const map = new Map()
  papers.forEach((p, pi) => {
    for (const e of p.summary?.errorRank || []) {
      const key = e.name || e.label || e.code || '未分类'
      if (!map.has(key)) map.set(key, { name: key, lost: new Array(papers.length).fill(0), qs: [] })
      const t = map.get(key)
      t.lost[pi] = e.lostScore || 0
      const qs = (e.questions || []).map((q) => `${q}（卷${pi + 1}）`)
      if (qs.length) t.qs.push(...qs)
    }
  })
  if (!map.size) return ''
  const rows = [...map.values()].sort((a, b) => {
    const sa = a.lost.reduce((x, y) => x + (y || 0), 0)
    const sb = b.lost.reduce((x, y) => x + (y || 0), 0)
    return sb - sa
  })
  const L = [`| 错因 | ${papers.map((_, i) => `试卷${i + 1} 失分`).join(' | ')} | 涉及题号 |`,
             '|---|---|---|---|']
  for (const r of rows) {
    const cells = r.lost.map((v) => (v === undefined ? '—' : String(v)))
    L.push(`| ${cellText(r.name)} | ${cells.join(' | ')} | ${cellText(r.qs.join('、'))} |`)
  }
  return L.join('\n')
}

/* ────────────────── 对比：难度 ────────────────── */

function buildDiffCompare(papers) {
  const map = new Map()
  papers.forEach((p, pi) => {
    const arr = p.summary?.difficultyRank || p.summary?.diffRank || []
    for (const d of arr) {
      const key = d.level || d.difficulty || d.name || '未分类'
      if (!map.has(key)) map.set(key, { name: key, lost: new Array(papers.length).fill(0) })
      map.get(key).lost[pi] = d.lostScore || 0
    }
  })
  if (!map.size) return ''
  const L = [`| 难度 | ${papers.map((_, i) => `试卷${i + 1} 失分`).join(' | ')} | 趋势 |`,
             '|---|---|---|---|']
  for (const r of map.values()) {
    const cells = r.lost.map((v) => (v === undefined ? '—' : String(v)))
    let trend = '—'
    if (r.lost.length === 2) {
      const d = (r.lost[1] || 0) - (r.lost[0] || 0)
      trend = d < 0 ? '↓ 失分减少' : d > 0 ? '↑ 失分增加' : '→ 持平'
    }
    L.push(`| ${cellText(r.name)} | ${cells.join(' | ')} | ${trend} |`)
  }
  return L.join('\n')
}

/* ────────────────── 共性：交集 ────────────────── */

function buildCommonKp(papers) {
  if (papers.length < 2) return ''
  const sets = papers.map((p) => new Set((p.summary?.kpRank || []).map((k) => k.knowledgePoint).filter(Boolean)))
  const common = [...sets[0]].filter((k) => sets.every((s) => s.has(k)))
  if (!common.length) return ''
  const L = ['| 共性薄弱知识点 | ' + papers.map((_, i) => `试卷${i + 1} 失分`).join(' | ') + ' | 累计失分 |',
             '|---|---|---|---|']
  for (const kp of common) {
    const lost = papers.map((p) => {
      const hit = (p.summary?.kpRank || []).find((k) => k.knowledgePoint === kp)
      return hit ? hit.lostScore : 0
    })
    L.push(`| ${cellText(kp)} | ${lost.join(' | ')} | ${lost.reduce((a, b) => a + b, 0)} |`)
  }
  return L.join('\n')
}

function buildCommonError(papers) {
  if (papers.length < 2) return ''
  const sets = papers.map((p) => new Set((p.summary?.errorRank || []).map((e) => e.name || e.code).filter(Boolean)))
  const common = [...sets[0]].filter((k) => sets.every((s) => s.has(k)))
  if (!common.length) return ''
  const L = ['| 共性错因 | ' + papers.map((_, i) => `试卷${i + 1} 失分`).join(' | ') + ' | 累计失分 |',
             '|---|---|---|---|']
  for (const name of common) {
    const lost = papers.map((p) => {
      const hit = (p.summary?.errorRank || []).find((e) => (e.name || e.code) === name)
      return hit ? hit.lostScore : 0
    })
    L.push(`| ${cellText(name)} | ${lost.join(' | ')} | ${lost.reduce((a, b) => a + b, 0)} |`)
  }
  return L.join('\n')
}

/* ═════════════════════════ 主入口 ═════════════════════════ */

/**
 * 生成报告 Markdown + 版式参数
 * @param {object} result paperAnalysisService 返回结构
 * @param {object} opts   { studentName?, teacherName? }
 */
export function buildAnalysisReportMarkdown(result, opts = {}) {
  const papers = result?.papers || []
  const merged = result?.merged
  const first = papers[0] || {}
  const subject = first.subject || '数学'
  const grade = first.grade || '高三'
  const multi = papers.length > 1

  const totalScore = merged ? merged.totalScore : (first.summary?.totalScore || 0)
  const fullScore = merged ? merged.fullScore : (first.summary?.fullScore || 0)
  const rate = merged ? merged.rate : (fullScore ? totalScore / fullScore : 0)
  const wrongTotal = papers.reduce((s, p) => s + (p.summary?.wrongCount || 0), 0)
  const confirmTotal = papers.reduce((s, p) => s + (p.summary?.needConfirmCount || 0), 0)

  const L = []

  /* ───────── 第一部分：单卷诊断报告 ───────── */
  L.push('# 第一部分　单卷诊断报告')
  L.push('')
  L.push(`> 本部分对 **${papers.length}** 份试卷**分别**给出独立诊断：每卷先看整体得分结构，再看逐题批改与错因，最后给出该卷小结。`)
  L.push('')

  papers.forEach((p, pi) => {
    const label = `试卷${pi + 1}`
    L.push(`## 第${cn(pi + 1)}份试卷诊断报告：${p.examName || label}`)
    L.push('')
    if (p.error) {
      L.push(`> ⚠️ 该卷批改异常：${p.error}`)
      L.push('')
      L.push(PAGE_BREAK)
      return
    }
    const s = p.summary || {}
    const pr = s.fullScore ? s.totalScore / s.fullScore : 0
    const hasWrong = !!(p.tables?.wrong && p.tables.wrong.trim())

    if (p.deepReport) {
      // ★ 优先用 AI 生成的深度诊断（教研级颗粒度：总评/逐题诊断/错因归因/模块能力/三层结论）
      L.push(p.deepReport)
      L.push('')
      L.push('#### 附：本卷原始批改明细')
      L.push('')
      L.push(normalizeTable(p.tables?.full) || '_暂无数据_')
      L.push('')
    } else {
      // 降级：AI 不可用时用结构化数据拼装
      L.push('### 1. 得分概览')
      L.push('')
      L.push('| 指标 | 数值 | 指标 | 数值 |')
      L.push('|---|---|---|---|')
      L.push(`| 满分 | ${num(s.fullScore)} | 得分 | ${num(s.totalScore)} |`)
      L.push(`| 得分率 | ${pct(pr)} | 错题数 | ${s.wrongCount || 0} |`)
      L.push(`| 待确认 | ${s.needConfirmCount || 0} | 视觉批改题数 | ${p.visionGradedCount || 0} |`)
      L.push('')
      L.push('### 2. 全卷批改明细')
      L.push('')
      L.push(normalizeTable(p.tables?.full) || '_暂无数据_')
      L.push('')
      L.push('### 3. 错题错因分析')
      L.push('')
      L.push(hasWrong ? normalizeTable(p.tables.wrong) : '本卷未产生错因归类数据。')
      L.push('')
      L.push('### 4. 逐题点评与提升建议')
      L.push('')
      L.push(buildReviewSection(p))
      L.push('')
      L.push('### 5. 本卷诊断小结')
      L.push('')
      L.push(buildPaperSummaryBlock(p))
      L.push('')
    }
    if (pi < papers.length - 1) L.push(PAGE_BREAK)
  })

  L.push(PAGE_BREAK)

  /* ───────── 第二部分：两卷对比分析 ───────── */
  if (multi) {
    L.push('# 第二部分　两卷对比分析')
    L.push('')
    L.push('> 把两份试卷的得分、知识点、错因、难度四个维度逐项对齐，看清**哪里一致、哪里变了**。')
    L.push('')

    if (result.crossReport) {
      // ★ 优先用 AI 生成的多卷对比（7 个维度：得分对比/知识点矩阵/错因对比/难度对比/
      //   答题行为对比/问题总清单/对比结论）
      L.push(result.crossReport)
      L.push('')
      L.push(PAGE_BREAK)
    } else {
    L.push('## 1. 得分与得分率对比')
    L.push('')
    L.push('| 试卷 | 得分 | 满分 | 得分率 | 错题数 | 相对变化 |')
    L.push('|---|---|---|---|---|---|')
    papers.forEach((p, i) => {
      const s = p.summary || {}
      const r = s.fullScore ? s.totalScore / s.fullScore : 0
      let rel = '—'
      if (i > 0) {
        const prev = papers[i - 1].summary || {}
        const prv = prev.fullScore ? prev.totalScore / prev.fullScore : 0
        const d = (r - prv) * 100
        rel = `${d >= 0 ? '+' : ''}${d.toFixed(1)} 个百分点`
      }
      L.push(`| ${cellText(p.examName || `试卷${i + 1}`)} | ${num(s.totalScore)} | ${num(s.fullScore)} | ${pct(r)} | ${s.wrongCount || 0} | ${rel} |`)
    })
    L.push('')

    L.push('## 2. 知识点掌握对比')
    L.push('')
    L.push(buildKpCompare(papers) || '_暂无知识点失分数据_')
    L.push('')

    L.push('## 3. 错因对比')
    L.push('')
    L.push(buildErrorCompare(papers) || '_暂无错因数据_')
    L.push('')

    L.push('## 4. 难度表现对比')
    L.push('')
    L.push(buildDiffCompare(papers) || '_暂无难度维度数据_')
    L.push('')

    L.push('## 5. 对比结论')
    L.push('')
    L.push(buildCompareConclusion(papers))
    L.push('')
    L.push(PAGE_BREAK)
    }
  }

  /* ───────── 第三部分：共性分析 ───────── */
  L.push(`# ${multi ? '第三' : '第二'}部分　共性分析`)
  L.push('')
  L.push('> 从多份试卷里抽出**反复出现**的短板——这类问题才是真正需要优先解决的。')
  L.push('')

  L.push('## 1. 共性薄弱知识点')
  L.push('')
  L.push(buildCommonKp(papers) || (multi
    ? '两份试卷未出现完全相同的薄弱知识点，说明失分点较为分散，需要按单卷小结逐项突破。'
    : '_本次仅一份试卷，无法做共性分析_'))
  L.push('')

  L.push('## 2. 共性错因')
  L.push('')
  L.push(buildCommonError(papers) || (multi
    ? '两份试卷未出现完全相同的错因类型。'
    : '_本次仅一份试卷，无法做共性分析_'))
  L.push('')

  if (merged?.commonWeakPoints?.length) {
    L.push('## 3. 系统识别出的共性薄弱点')
    L.push('')
    merged.commonWeakPoints.forEach((w, i) => {
      L.push(`${i + 1}. ${typeof w === 'string' ? w : (w?.text || w?.name || JSON.stringify(w))}`)
    })
    L.push('')
  }
  if (merged?.commonErrorPatterns?.length) {
    L.push(`## ${merged?.commonWeakPoints?.length ? '4' : '3'}. 系统识别出的共性错因`)
    L.push('')
    merged.commonErrorPatterns.forEach((e, i) => {
      L.push(`${i + 1}. ${typeof e === 'string' ? e : (e?.text || e?.name || JSON.stringify(e))}`)
    })
    L.push('')
  }

  L.push(PAGE_BREAK)

  /* ───────── 第四部分：整体诊断 ───────── */
  L.push(`# ${multi ? '第四' : '第三'}部分　整体诊断与提升方案`)
  L.push('')

  L.push('## 1. 整体诊断结论')
  L.push('')
  if (merged?.diagnosis) {
    L.push(renderDiagnosis(merged.diagnosis))
  } else {
    L.push(`本次共批改 **${papers.length}** 份试卷，总分 **${num(totalScore)} / ${num(fullScore)}**，得分率 **${pct(rate)}**，累计错题 **${wrongTotal}** 道，待确认 **${confirmTotal}** 道。`)
  }
  L.push('')

  L.push('## 2. 关键指标汇总')
  L.push('')
  L.push('| 指标 | 数值 |')
  L.push('|---|---|')
  L.push(`| 试卷份数 | ${papers.length} |`)
  L.push(`| 总得分 | ${num(totalScore)} |`)
  L.push(`| 满分 | ${num(fullScore)} |`)
  L.push(`| 得分率 | ${pct(rate)} |`)
  L.push(`| 错题数 | ${wrongTotal} |`)
  L.push(`| 待确认题 | ${confirmTotal} |`)
  L.push('')

  L.push('## 3. 分阶段提升方案')
  L.push('')
  L.push('| 阶段 | 周期 | 重点 | 具体动作 |')
  L.push('|---|---|---|---|')
  L.push('| 立即执行 | 3 天内 | 补最薄弱的 1–2 个知识点 | 逐题重做错题 + 写出每步依据，不看答案 |')
  L.push('| 短期强化 | 2 周 | 稳定中档题拿分 | 同类题限时训练，每天 1 组，目标是零失误 |')
  L.push('| 中期目标 | 1 个月 | 压轴题结构化表达 | 按「设—列—解—验」四步写完整解答，训练分步给分意识 |')
  L.push('')

  L.push('## 4. 后续训练建议')
  L.push('')
  const topKp = []
  papers.forEach((p) => {
    for (const k of (p.summary?.kpRank || []).slice(0, 3)) {
      if (k.knowledgePoint && !topKp.includes(k.knowledgePoint)) topKp.push(k.knowledgePoint)
    }
  })
  if (topKp.length) {
    L.push(`- **优先突破**：${topKp.slice(0, 4).join('、')}`)
  }
  const topErr = []
  papers.forEach((p) => {
    for (const e of (p.summary?.errorRank || []).slice(0, 3)) {
      const n = e.name || e.code
      if (n && !topErr.includes(n)) topErr.push(n)
    }
  })
  if (topErr.length) {
    L.push(`- **重点纠错习惯**：${topErr.slice(0, 4).join('、')}`)
  }
  L.push('- **复盘节奏**：每 3 天重做一次错题本，只看错因，不重抄题目')
  L.push('- **订正标准**：错题必须有「错因 + 正确思路 + 一句提醒」三要素才算完成')
  L.push('')

  /* ───────── 附录 ───────── */
  L.push('---')
  L.push('')
  L.push('## 附录：批改说明与免责声明')
  L.push('')
  const providers = [...new Set(papers.map((p) => p.aiProvider).filter(Boolean))]
  L.push(`- 批改引擎：${providers.length ? providers.join(' / ') : '本地规则引擎'}`)
  L.push(`- 视觉批改题数：${papers.reduce((s, p) => s + (p.visionGradedCount || 0), 0)} 道`)
  const unresolved = papers.flatMap((p) => p.unresolvedQuestions || [])
  if (unresolved.length) {
    L.push(`- 未匹配到标准答案的题目：${unresolved.length} 道（相关结论仅供老师复核）`)
  }
  L.push('- 报告由「华祺云师AI」自动生成，AI 点评与错因归类为辅助参考，最终判断请以教师复核为准。')
  L.push('')

  const markdown = L.join('\n')

  /* ───────── 版式参数（封面 / 目录 / 页眉页脚）───────── */
  const examNames = papers.map((p) => p.examName).filter(Boolean)
  const layout = {
    cover: {
      title: `${grade}${subject}学习诊断报告`,
      subtitle: multi ? examNames.join('　·　') : (examNames[0] || '试卷分析'),
      meta: [
        ['考试名称', multi ? `${examNames.length} 份试卷` : (examNames[0] || '—')],
        ['学科 / 年级', `${subject} / ${grade}`],
        ...(opts.studentName ? [['学生', opts.studentName]] : []),
        ...(opts.teacherName ? [['教师', opts.teacherName]] : []),
        ['报告生成日期', today()],
      ],
      metrics: [
        [`${num(totalScore)} / ${num(fullScore)}`, '总得分', `得分率 ${pct(rate)}`],
        [`${wrongTotal}`, '错题总数', `待确认 ${confirmTotal} 道`],
        [`${papers.length}`, '批改份数', multi ? '含对比分析' : '单卷诊断'],
      ],
      footer: '本报告由华祺云师AI 自动生成，含逐题诊断、对比分析与提升方案。',
    },
    toc: buildToc(papers, multi),
    header: {
      left: `${grade}${subject}学习诊断报告`,
      right: opts.studentName ? `学生：${opts.studentName}` : (examNames[0] || ''),
    },
    footer: '华祺云师AI · 学习诊断中心',
  }

  return { markdown, layout }
}

/** 目录条目 */
function buildToc(papers, multi) {
  const items = [
    { title: '第一部分　单卷诊断报告', sub: papers.map((p, i) => `${i + 1}. ${p.examName || `试卷${i + 1}`}`).join('　　') },
  ]
  if (multi) {
    items.push({ title: '第二部分　两卷对比分析', sub: '得分与得分率对比　知识点掌握对比　错因对比　难度表现对比　对比结论' })
    items.push({ title: '第三部分　共性分析', sub: '共性薄弱知识点　共性错因　系统识别的共性问题' })
    items.push({ title: '第四部分　整体诊断与提升方案', sub: '整体诊断结论　关键指标汇总　分阶段提升方案　后续训练建议' })
  } else {
    items.push({ title: '第二部分　共性分析', sub: '共性薄弱知识点　共性错因' })
    items.push({ title: '第三部分　整体诊断与提升方案', sub: '整体诊断结论　关键指标汇总　分阶段提升方案　后续训练建议' })
  }
  items.push({ title: '附录：批改说明与免责声明', sub: '批改引擎　视觉批改统计　免责说明' })
  return items
}

/** 中文数字（1-10） */
function cn(n) {
  const m = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  return m[n] || String(n)
}

/** 对比结论 */
function buildCompareConclusion(papers) {
  const L = []
  const s0 = papers[0].summary || {}
  const s1 = papers[1].summary || {}
  const r0 = s0.fullScore ? s0.totalScore / s0.fullScore : 0
  const r1 = s1.fullScore ? s1.totalScore / s1.fullScore : 0
  const d = (r1 - r0) * 100

  if (Math.abs(d) < 1) {
    L.push(`- 两份试卷得分率基本持平（${pct(r0)} ↔ ${pct(r1)}），说明**水平稳定**，但也说明**没有突破瓶颈**。`)
  } else if (d > 0) {
    L.push(`- 试卷2 得分率较试卷1 **提升 ${d.toFixed(1)} 个百分点**（${pct(r0)} → ${pct(r1)}），说明训练方法有效，应固化该策略。`)
  } else {
    L.push(`- 试卷2 得分率较试卷1 **下降 ${Math.abs(d).toFixed(1)} 个百分点**（${pct(r0)} → ${pct(r1)}），需要排查是状态波动还是难度失配。`)
  }

  const set0 = new Set((s0.kpRank || []).map((k) => k.knowledgePoint).filter(Boolean))
  const set1 = new Set((s1.kpRank || []).map((k) => k.knowledgePoint).filter(Boolean))
  const common = [...set0].filter((k) => set1.has(k))
  if (common.length) {
    L.push(`- 两卷**重复失分**的知识点：${common.slice(0, 6).join('、')} —— 这些是真正需要优先解决的问题。`)
  } else {
    L.push('- 两卷未出现完全重复的失分知识点，说明短板**分散**，需要按卷逐项清理而非集中突击。')
  }

  const e0 = new Set((s0.errorRank || []).map((e) => e.name || e.code).filter(Boolean))
  const e1 = new Set((s1.errorRank || []).map((e) => e.name || e.code).filter(Boolean))
  const commonErr = [...e0].filter((k) => e1.has(k))
  if (commonErr.length) {
    L.push(`- 两卷**重复出现**的错因：${commonErr.slice(0, 5).join('、')} —— 属于习惯性问题，靠规范训练可快速纠正。`)
  }

  const improved = []
  for (const k of set1) {
    if (set0.has(k)) continue
    const hit = (s1.kpRank || []).find((x) => x.knowledgePoint === k)
    if (hit && (hit.lostScore || 0) > 0) improved.push(`${k}（试卷2 失 ${hit.lostScore} 分）`)
  }
  if (improved.length) {
    L.push(`- 试卷2 新出现的失分点：${improved.slice(0, 5).join('、')} —— 这些是**尚未暴露过的盲区**。`)
  }
  return L.join('\n')
}

export default buildAnalysisReportMarkdown
