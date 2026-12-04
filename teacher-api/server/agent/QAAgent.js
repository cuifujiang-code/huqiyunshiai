/**
 * QAAgent.js —— 独立质检裁判员
 * ------------------------------------------------------------------
 * 职责：接收执行智能体的产物，对照「100% 达标」断言死磕判定，输出格式化错误报告。
 * 铁律：
 *   1. 不通过就不算完成，绝不放过任何瑕疵。
 *   2. 必须接入视觉模型（图题匹配 / GGB 拓扑）。
 *   3. 报告必须机器可读（供 FixerAgent 定向修复）。
 *
 * 支持三类产物：
 *   parse  —— Markdown 试卷：选择题 A/B/C/D 完整性 + 每题 summary ≤50 字
 *   layout —— HTML/PDF：裸奔源码 0 处 + 解答题答题留白
 *   draw   —— 图片：原图宽高比误差<2% + GGB 图过视觉拓扑审查
 */
import fs from 'node:fs'
import path from 'node:path'

const APP_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..')

/** 动态 import 本仓模块（兼容 ESM 路径） */
async function load(rel) {
  return import(new URL(rel, import.meta.url).href)
}

const SUMMARY_MAX = 50

function visibleText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function hasAllOptions(markdown, required) {
  if (!required || !required.length) return { ok: true, found: [], missing: [] }
  const found = required.filter((k) => new RegExp(`(?:^|\\n)\\s*${k}\\s*[.．、)）]`, 'm').test(markdown))
  const missing = required.filter((k) => !found.includes(k))
  return { ok: missing.length === 0, found, missing }
}

export class QAAgent {
  /**
   * 质检入口
   * @param {{agentType:'parse'|'layout'|'draw', product:object, expected:object, caseId?:string}} input
   * @returns {Promise<{verdict:'PASS'|'FAIL', score:number, issues:Array, report:string}>}
   */
  async review({ agentType, product = {}, expected = {}, caseId = '', signal }) {
    let issues = []
    if (agentType === 'parse') issues = await this._reviewParse(product, expected)
    else if (agentType === 'layout') issues = await this._reviewLayout(product, expected)
    else if (agentType === 'draw') issues = await this._reviewDraw(product, expected, signal)
    else if (agentType === 'figure') issues = await this._reviewFigure(product, expected, signal)
    else issues = [{ code: 'UNKNOWN_AGENT', label: '未知智能体', detail: agentType, fatal: true }]

    const fatal = issues.filter((i) => i.fatal !== false)
    const verdict = fatal.length ? 'FAIL' : 'PASS'
    const score = fatal.length ? 0 : 100
    const report = this._formatReport(caseId, agentType, verdict, issues)
    return { verdict, score, issues, report }
  }

  // ── 解析：选项完整 + summary ≤50 字 ──
  async _reviewParse(product, expected) {
    const issues = []
    const markdown = String(product.markdown || '')
    const summary = String(product.summary || '').trim()

    if (!markdown.trim()) {
      issues.push({ code: 'EMPTY_MARKDOWN', label: '内容为空', detail: '重组产物为空', fatal: true })
      return issues
    }
    const opt = hasAllOptions(markdown, expected.required_options || [])
    if (!opt.ok) {
      issues.push({
        code: 'OPTIONS_MISSING', label: '选项缺失',
        detail: `缺 ${opt.missing.join('')}（已找到 ${opt.found.join('') || '无'}）`, fatal: true,
        fixHint: 'recompose_retry',
      })
    }
    if (expected.require_summary) {
      if (!summary) {
        issues.push({ code: 'SUMMARY_MISSING', label: '缺点睛评析', detail: '未生成 summary', fatal: true, fixHint: 'summary_generate' })
      } else if (summary.length > SUMMARY_MAX) {
        issues.push({
          code: 'SUMMARY_TOO_LONG', label: '点睛评析超长',
          detail: `${summary.length} 字，超出 ${SUMMARY_MAX} 字上限`, fatal: true,
          fixHint: 'summary_compress', payload: { summary, max: SUMMARY_MAX },
        })
      }
    }
    return issues
  }

  // ── 排版：无裸奔源码 + 解答题留白 ──
  async _reviewLayout(product, expected) {
    const issues = []
    const { markdownToExamBodyHtml } = await load('../paperTools/examLayoutEngine.js')
    const markdown = String(product.markdown || '')
    let bodyHtml = ''
    try {
      bodyHtml = markdownToExamBodyHtml(markdown, product.figures || [], product.layout || {})
    } catch (e) {
      issues.push({ code: 'LAYOUT_RENDER_FAIL', label: '渲染失败', detail: String(e?.message || e).slice(0, 80), fatal: true, fixHint: 'layout_retry' })
      return issues
    }

    const text = visibleText(bodyHtml)
    const bareMath = text.match(/\$(?!\$)[^$\n]{1,300}\$/g) || []
    const bareImg = text.match(/<img\b[^>]*>?/gi) || []
    const bareFig = text.match(/\[\[FIG:[^\]]+\]\]/g) || []
    const bareCount = bareMath.length + bareImg.length + bareFig.length
    if (bareCount > 0) {
      issues.push({
        code: 'BARE_SOURCE', label: '源码裸奔',
        detail: `公式${bareMath.length} 图片${bareImg.length} 占位${bareFig.length}`, fatal: true,
        fixHint: 'layout_retry',
        payload: { sample: text.slice(0, 160) },
      })
    }
    const isSolution = !!expected.require_answer_space
    if (isSolution && !/class="answer-space"/.test(bodyHtml)) {
      issues.push({ code: 'NO_ANSWER_SPACE', label: '解答题缺答题区', detail: '未生成 .answer-space', fatal: true, fixHint: 'layout_retry' })
    }
    return issues
  }

  // ── 绘图：宽高比 / GGB 视觉拓扑 / 图题匹配 ──
  async _reviewDraw(product, expected, signal) {
    const issues = []
    const mode = product.mode || (product.ggbFrameBase64 ? 'ggb' : 'cv')

    if (mode === 'cv') {
      const { inputPath, outputPath } = product
      if (!inputPath || !outputPath) {
        issues.push({ code: 'CV_MISSING', label: '缺清洗产物', detail: '缺输入或输出图', fatal: true, fixHint: 'draw_retry' })
        return issues
      }
      try {
        const sharp = (await load('../../node_modules/sharp/lib/index.js')).default
        const a = await sharp(inputPath).metadata()
        const b = await sharp(outputPath).metadata()
        if (!a.width || !a.height || !b.width || !b.height) throw new Error('读取尺寸失败')
        const rIn = a.width / a.height
        const rOut = b.width / b.height
        const errPct = Math.abs(rOut - rIn) / rIn * 100
        if (errPct >= 2) {
          issues.push({
            code: 'ASPECT_DISTORTED', label: '宽高比失真',
            detail: `原 ${a.width}x${a.height} → 出 ${b.width}x${b.height}，误差 ${errPct.toFixed(2)}%`, fatal: true,
            fixHint: 'draw_retry',
          })
        }
      } catch (e) {
        issues.push({ code: 'ASPECT_CHECK_FAIL', label: '比例检测失败', detail: String(e?.message || e).slice(0, 60), fatal: true, fixHint: 'draw_retry' })
      }
    } else if (mode === 'ggb') {
      const b64 = product.ggbFrameBase64
      if (!b64) {
        issues.push({ code: 'GGB_NO_FRAME', label: 'GGB 无关键帧', detail: '未生成关键帧图', fatal: true, fixHint: 'ggb_retry' })
        return issues
      }
      try {
        const { checkGgbStructureSanity } = await load('../paperTools/figureVisionQA.js')
        const r = await checkGgbStructureSanity({ stem: String(product.stem || ''), imageBase64: b64, timeoutMs: 30000, signal })
        if (r.verdict !== 'PASS') {
          issues.push({
            code: 'GGB_TOPOLOGY_BAD', label: 'GGB 拓扑不合格',
            detail: `${r.reason || '视觉判定不通过'}${r.structureSays ? '｜' + r.structureSays : ''}`, fatal: true,
            fixHint: 'ggb_retry',
            payload: { reason: r.reason, structureSays: r.structureSays },
          })
        }
      } catch (e) {
        issues.push({ code: 'GGB_VISION_FAIL', label: 'GGB 视觉审查不可用', detail: String(e?.message || e).slice(0, 60), fatal: true, fixHint: 'ggb_retry' })
      }
    } else if (mode === 'placeholder') {
      // 零妥协：不再接受占位符兜底，图必须真实画对
      issues.push({
        code: 'PLACEHOLDER_REJECTED', label: '拒绝占位符兜底',
        detail: '零妥协模式下不允许以占位符替代图形，必须重绘至通过', fatal: true, fixHint: 'ggb_retry',
      })
    } else {
      issues.push({ code: 'DRAW_MODE_UNKNOWN', label: '绘图模式未知', detail: String(mode), fatal: true })
    }

    // 图题匹配（若提供了题干与原图，额外做一次语义匹配，仅对有真实原图的场景）
    if (product.checkFigureMatch && product.figureBase64) {
      try {
        const { checkFigureMatchesQuestion } = await load('../paperTools/figureVisionQA.js')
        const r = await checkFigureMatchesQuestion({ stem: String(product.stem || ''), imageBase64: product.figureBase64, timeoutMs: 30000, signal })
        if (r.verdict !== 'PASS') {
          issues.push({
            code: 'FIGURE_MISMATCH', label: '图文不匹配',
            detail: `${r.reason || ''}${r.figureSays ? '｜' + r.figureSays : ''}`, fatal: true,
            fixHint: 'draw_retry',
          })
        }
      } catch (e) {
        // 零妥协：视觉审查不可用时也必须 fail-closed，绝不放行未经质检的图
        issues.push({
          code: 'FIGURE_MATCH_UNAVAILABLE', label: '图题匹配审查不可用',
          detail: String(e?.message || e).slice(0, 80), fatal: true, fixHint: 'draw_retry',
        })
      }
    }
    return issues
  }

  /**
   * ★ 前端所有绘图入口的统一质检（2026-12-04）
   * 三道闸门：确定性结构 → 题干/生成图多模态语义 → 出版级六项视觉终审。
   * 三道全绿才 PASS；任一异常一律 fail-closed。
   */
  async _reviewFigure(product, expected, signal) {
    const issues = []
    const stem = String(product.stem || expected.stem || '')
    const dataUrl = String(product.dataUrl || '')
    const b64 = product.ggbFrameBase64 || dataUrl.replace(/^data:[^;]+;base64,/, '')
    if (!stem.trim()) issues.push({ code: 'STEM_MISSING', label: '缺题干', detail: '无法做图文一致性审查', fatal: true, fixHint: 'figure_qa_refix' })
    if (!b64 || b64.length < 500) {
      issues.push({ code: 'FIGURE_EMPTY', label: '生成图为空', detail: '没有可供终审的 PNG', fatal: true, fixHint: 'figure_qa_refix' })
      return issues
    }
    // 图像本身能解码、有实际尺寸
    try {
      const sharp = (await load('../../node_modules/sharp/lib/index.js')).default
      const meta = await sharp(Buffer.from(b64, 'base64')).metadata()
      if (!(meta.width > 20 && meta.height > 20)) throw new Error(`异常尺寸 ${meta.width}x${meta.height}`)
    } catch (e) {
      issues.push({ code: 'FIGURE_UNREADABLE', label: '生成图不可读', detail: String(e?.message || e).slice(0, 80), fatal: true, fixHint: 'figure_qa_refix' })
    }

    // ① 确定性几何断言（纯代码，替代视觉模型判拓扑）
    //    顶点/棱数、分点是否落在棱上、虚实线遮挡、投影比例、标注压线
    //    全部由 figureGeometryAssert 计算，视觉模型不参与。
    const spec = product.spec
    if (!spec || typeof spec !== 'object') {
      issues.push({ code: 'SPEC_MISSING', label: '缺结构参数', detail: 'Fixer 无法定向重画', fatal: true, fixHint: 'figure_qa_refix' })
    } else if ((spec.shape && spec.shape !== 'none') || spec.conic || spec.conicMeta) {
      try {
        const { failingChecks } = await load('../paperTools/figureGeometryAssert.js')
        const r = failingChecks(spec)
        for (const f of r.failures) {
          issues.push({
            code: f.code,
            label: f.name,
            detail: f.detail,
            fatal: true,
            fixHint: 'figure_qa_refix',
            payload: { shape: r.shape, check: f.code },
          })
        }
      } catch (e) {
        issues.push({ code: 'GEOMETRY_ASSERT_FAIL', label: '几何断言执行失败', detail: String(e?.message || e).slice(0, 80), fatal: true, fixHint: 'figure_qa_refix' })
      }
    }

    // ② 形实一致性：只做粗粒度对象类型确认（四棱锥不能被画成长方体）
    let semantic = null
    try {
      const { checkStemFigureSemantics } = await load('../paperTools/figureVisionQA.js')
      semantic = await checkStemFigureSemantics({ stem, imageBase64: b64, nonce: product.nonce || Date.now(), signal })
      if (semantic.verdict !== 'PASS') {
        const unavailable = /VISION_SERVICE_DOWN|不可用|timeout|超时/i.test(String(semantic.reason || ''))
        issues.push({
          code: unavailable ? 'VISUAL_SERVICE_DOWN' : 'FIGURE_SEMANTIC_MISMATCH',
          label: unavailable ? '视觉服务不可用' : '形实不符（粗粒度语义）',
          detail: `题干：${semantic.stemSays || '—'}；图中：${semantic.figureSays || '—'}；${semantic.reason || ''}`,
          fatal: true,
          fixHint: unavailable ? 'need_human' : 'figure_qa_refix',
          payload: { stemSays: semantic.stemSays, figureSays: semantic.figureSays, reason: semantic.reason },
        })
      }
    } catch (e) {
      issues.push({ code: 'VISUAL_SERVICE_DOWN', label: '视觉服务不可用', detail: String(e?.message || e).slice(0, 80), fatal: true, fixHint: 'need_human' })
    }

    // ③ 画面质量终审（水印/模糊/裁切/机械命名；不判几何）
    try {
      const { checkFigureQuality } = await load('../paperTools/figureVisionQA.js')
      const q = await checkFigureQuality({
        stem, imageBase64: b64, nonce: product.nonce || Date.now(), timeoutMs: 60000, signal,
      })
      if (q.verdict !== 'PASS') {
        issues.push({
          code: 'FIGURE_QUALITY_BAD', label: '画面质量不合格',
          detail: `${q.reason || ''}${q.structureSays ? '｜' + q.structureSays : ''}`,
          fatal: true, fixHint: 'figure_qa_refix',
          payload: { sub: q.sub },
        })
      }
    } catch (e) {
      issues.push({ code: 'VISUAL_SERVICE_DOWN', label: '视觉服务不可用', detail: String(e?.message || e).slice(0, 80), fatal: true, fixHint: 'need_human' })
    }
    return issues
  }

  _formatReport(caseId, agentType, verdict, issues) {
    const lines = [
      `【QA 报告】case=${caseId || '-'} agent=${agentType} verdict=${verdict}`,
      ...issues.map((i, n) => `  ${n + 1}. [${i.code}] ${i.label}：${i.detail}${i.fixHint ? ` → 修复策略:${i.fixHint}` : ''}`),
    ]
    return lines.join('\n')
  }
}

export const qaAgent = new QAAgent()
export default QAAgent
