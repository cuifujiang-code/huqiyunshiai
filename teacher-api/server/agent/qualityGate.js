/**
 * qualityGate.js —— 全局自审闸门（防跑偏纪律 1 的代码化）
 *
 * 三铁律：
 *   1. 质量大于速度：自动生成内容必须自审；不达标宁可留白提示，绝不输出空壳/错图。
 *   2. 零人工兜底：不提供"老师手动点坐标"式降级；失败由 Agent 自主重试或留白。
 *   3. 数据资产至上：只有 audit.passed 的产物才允许写入黄金语料池。
 */
import fs from 'node:fs'

const ok = (cond, label, detail = '') => ({ label, pass: !!cond, detail })

function collectText(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (node.type === 'text' && node.text) out.push(node.text)
  if (Array.isArray(node.content)) for (const c of node.content) collectText(c, out)
  return out
}

function countType(node, type, n = 0) {
  if (!node || typeof node !== 'object') return n
  if (node.type === type) n += 1
  if (Array.isArray(node.content)) for (const c of node.content) n = countType(c, type, n)
  return n
}

/** 无损解析自审：公式/例题/配图/正文四项硬指标。 */
export function auditLosslessParse(payload = {}) {
  const tiptap = payload.tiptap || {}
  const stats = payload.stats || {}
  const assets = payload.assets || {}
  const text = collectText(tiptap).join('')
  const holes = (text.match(/【公式待补】/g) || []).length
  const ole = Number(stats.formula_stats?.withOle || 0)
  const formulas = Number(stats.formulas || 0)
  const examples = Number(stats.examples || 0)
  const images = Number(stats.images || 0)
  const assetCount = Object.keys(assets).length
  const rawHollow = (() => {
    const bad = []
    const walk = (n) => {
      if (!n || typeof n !== 'object') return
      if (n.type === 'exampleContainer' && /且\s*，\s*．/.test(String(n.attrs?.rawTitle || ''))) bad.push(n.attrs.rawTitle)
      if (Array.isArray(n.content)) n.content.forEach(walk)
    }
    walk(tiptap)
    return bad
  })()

  const checks = [
    ok(text.length > 200, '正文完整保留', `text_chars=${text.length}`),
    ok(ole === 0 || formulas >= ole * 0.95, 'OLE 公式覆盖率≥95%', `formulas=${formulas}, ole=${ole}`),
    ok(holes <= Math.max(1, Math.floor(ole * 0.01)), '无批量公式空洞', `holes=${holes}`),
    ok(examples > 0, '例题已识别', `examples=${examples}`),
    ok(images === 0 || assetCount >= Math.min(images, 1), '配图资产已导出', `refs=${images}, assets=${assetCount}`),
    ok(rawHollow.length === 0, 'rawTitle 无空洞', `hollow=${rawHollow.length}`),
  ]
  const score = checks.filter((c) => c.pass).length / checks.length
  return {
    kind: 'tiptap_lossless',
    passed: score >= 0.85,
    score: Number(score.toFixed(3)),
    checks,
    note: score >= 0.85 ? '无损解析自审通过' : '解析结果未达出版标准：宁可留白，不接受空壳讲义',
  }
}

/** 动态 GGB 自审：文件真实存在、关键帧齐全、视觉质检未被绕过。 */
export function auditGgb(result = {}, { vision = null } = {}) {
  const arts = result.artifacts || {}
  const frames = (Array.isArray(result.frames) && result.frames.length ? result.frames
    : (Array.isArray(arts.frames) ? arts.frames : []))
  const files = [arts.ggb, arts.preview, arts.handout, ...frames].filter(Boolean)
  const validFiles = files.filter((f) => {
    try { return fs.existsSync(f.path) && fs.statSync(f.path).size > 64 } catch { return false }
  })
  const verdict = String(vision?.verdict || 'UNAVAILABLE')
  const rejected = verdict === 'REJECT'
  const visionPass = verdict === 'PASS'
  const checks = [
    ok(!!arts.ggb, 'GGB 工程已生成', arts.ggb?.name || ''),
    ok(frames.length >= 2, '关键帧≥2', `frames=${frames.length}`),
    ok(validFiles.length === files.length && files.length >= 3, '产物文件真实落盘', `${validFiles.length}/${files.length}`),
    ok(!rejected, '视觉质检未判 REJECT', `verdict=${verdict}`),
  ]
  const score = checks.filter((c) => c.pass).length / checks.length
  return {
    kind: 'ggb_dynamic',
    // UNAVAILABLE 不算合格语料：允许预览交付，但 allowAsset=false，绝不入库。
    passed: score >= 0.75 && !rejected,
    allowAsset: visionPass && score >= 0.85,
    score: Number(score.toFixed(3)),
    checks,
    vision,
    note: rejected ? '视觉质检 REJECT：产物禁止入库'
      : visionPass ? 'GGB 自审通过，允许入库'
        : '视觉模型未配置：规则自审通过，产物仅供预览，禁止入库',
  }
}

/** 学情报告自审：必须有非空正文与真实产物文件。 */
export function auditReport(result = {}) {
  const artifact = result.artifact || result.pdf || null
  const bytes = Number(artifact?.bytes || 0)
  const checks = [
    ok(bytes > 1024, '报告产物非空', `bytes=${bytes}`),
    ok(!!String(result.summary || '').trim(), '报告摘要存在'),
  ]
  const score = checks.filter((c) => c.pass).length / checks.length
  return { kind: 'study_report', passed: score === 1, score, checks, note: score === 1 ? '报告自审通过' : '报告为空壳，拒绝交付' }
}

export function auditByTaskType(taskType, payload, opts = {}) {
  switch (taskType) {
    case 'parse_document_lossless': return auditLosslessParse(payload)
    case 'draw_geometry_ggb': return auditGgb(payload, opts)
    case 'generate_study_report': return auditReport(payload)
    default: return { kind: taskType, passed: true, score: 1, checks: [], note: '通用任务无专属闸门（仍禁止入库空壳）' }
  }
}

export default { auditLosslessParse, auditGgb, auditReport, auditByTaskType }
