/**
 * figure_restore_contract.js —— 图还原接口契约（v3）
 *
 * 统一 figure 资产字段，供 parse / render / 验收 / agent-board 复用：
 *  - fallback 枚举：clean | original_with_marks | vector_traced | student_drawing_blank
 *  - 质量字段：ssim（0~1）、ink_residual（0/整数）、template（模板 id）
 *  - 不变量：vector_traced 必须 ssim>=0.9 且 ink_residual===0；
 *            student_drawing_blank 不得带 dataUrl 入卷。
 */
export const FIGURE_FALLBACKS = Object.freeze([
  'clean',
  'original_with_marks',
  'vector_traced',
  'student_drawing_blank',
  'template',
])

export const FIGURE_SOURCES = Object.freeze([
  'original-crop',
  'redrawn-commander',
  'standard-redraw',
  'tight-visual',
  'figure-missing',
  'figure-missing-handwritten',
  'figure-missing-dirty',
  'template',
])

export function normalizeFigureRestoreFigure(fig = {}) {
  const fallback = FIGURE_FALLBACKS.includes(fig.fallback) ? fig.fallback : 'clean'
  const source = String(fig.source || 'original-crop')
  const restore = fig.restore && typeof fig.restore === 'object' ? fig.restore : {}
  return {
    id: String(fig.id || ''),
    source,
    fallback,
    caption: String(fig.caption || ''),
    dataUrl: typeof fig.dataUrl === 'string' ? fig.dataUrl : '',
    width: Number(fig.width) || null,
    height: Number(fig.height) || null,
    template: String(fig.template || restore.template || ''),
    ssim: fig.ssim != null ? Number(fig.ssim) : (restore.ssim != null ? Number(restore.ssim) : null),
    ink_residual: fig.ink_residual != null ? Number(fig.ink_residual) : (restore.ink_residual != null ? Number(restore.ink_residual) : null),
    labels: Array.isArray(fig.labels) ? fig.labels.map(String) : (Array.isArray(restore.labels) ? restore.labels.map(String) : []),
    equation_consistent: !!(fig.equation_consistent ?? restore.equation_consistent),
    labels_ok: !!(fig.labels_ok ?? restore.labels_ok),
    dash_ok: !!(fig.dash_ok ?? restore.dash_ok),
    dash_count: fig.dash_count != null ? Number(fig.dash_count) : (restore.dash_count != null ? Number(restore.dash_count) : null),
  }
}

export function validateFigureRestoreFigure(fig = {}) {
  const f = normalizeFigureRestoreFigure(fig)
  const errors = []
  if (!f.id) errors.push('缺少 id')
  if (!FIGURE_FALLBACKS.includes(f.fallback)) errors.push(`非法 fallback: ${f.fallback}`)
  if (!FIGURE_SOURCES.includes(f.source) && !f.source.startsWith('figure-missing')) errors.push(`非法 source: ${f.source}`)
  if (f.fallback === 'vector_traced') {
    if (!(Number(f.ssim) >= 0.9)) errors.push(`vector_traced 需要 ssim>=0.9（实际 ${f.ssim}）`)
    if (Number(f.ink_residual) !== 0) errors.push(`vector_traced 需要 ink_residual=0（实际 ${f.ink_residual}）`)
  }
  if (f.fallback === 'student_drawing_blank' && f.dataUrl) errors.push('student_drawing_blank 不得带 dataUrl')
  if (f.fallback === 'template') {
    if (f.equation_consistent !== true) errors.push('template 需要方程一致性校验通过')
    if (f.labels_ok !== true) errors.push('template 需要标注齐全')
    if (f.dash_ok !== true) errors.push('template 需要虚线数量一致')
    if (Number(f.ink_residual) !== 0) errors.push('template 需要 ink_residual=0')
    if (!f.dataUrl) errors.push('template 需要 dataUrl')
  }
  return { ok: errors.length === 0, errors, figure: f }
}

export function summarizeFigureRestore(figures = []) {
  const normalized = figures.map(normalizeFigureRestoreFigure)
  const validation = normalized.map(validateFigureRestoreFigure)
  const included = normalized.filter((f) => !!f.dataUrl)
  return {
    total: normalized.length,
    included: included.length,
    printedMissing: normalized.filter((f) => f.fallback !== 'student_drawing_blank' && !f.dataUrl).length,
    studentDrawingsInPaper: normalized.filter((f) => f.fallback === 'student_drawing_blank' && !!f.dataUrl).length,
    vectorTraced: normalized.filter((f) => f.fallback === 'vector_traced').length,
    allSsimOk: normalized.every((f) => f.fallback !== 'vector_traced' || Number(f.ssim) >= 0.9),
    allInkResidualZero: normalized.every((f) => f.fallback !== 'vector_traced' || Number(f.ink_residual) === 0),
    invalid: validation.filter((v) => !v.ok).map((v) => ({ id: v.figure.id, errors: v.errors })),
  }
}

export default { FIGURE_FALLBACKS, FIGURE_SOURCES, normalizeFigureRestoreFigure, validateFigureRestoreFigure, summarizeFigureRestore }
