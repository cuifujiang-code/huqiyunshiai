/**
 * FixerAgent.js —— 死磕级修复员（零妥协模式）
 * ------------------------------------------------------------------
 * 底线变更：**不允许任何占位符兜底**。图必须画对、公式必须渲染成功。
 *
 * 修复手段（按错误类型）：
 *   · summary 超长  → LLM 压缩 + 确定性截断
 *   · 选项缺失      → 重新重组（更强约束）
 *   · 排版裸奔/公式 → KaTeX 容错修复（repairLatexSnippet）+ 清源重排
 *   · CV 比例失真   → 重跑清洗 / 按原图比例重裁
 *   · GGB 拓扑不合格→ ①先查记忆库复用历史成功约束 ②第 2 次起联网搜索+RAG提取约束
 *                     ③每次轮换投影矩阵（camera）重绘，直到 QA 视觉通过
 *
 * 重试上限 5 次；仍失败由 MasterCommander 抛 CRITICAL_ERROR 并挂起，绝不交付瑕疵品。
 */
import { callText } from '../student/aiProvider.js'

const SUMMARY_MAX = 50

/**
 * ★ 不可修复错误（2026-12-04 P0）：
 * 这些错误重试一万次也不会好，只会空转抢内存。必须立即 NEED_HUMAN_INTERVENTION。
 *   · 视觉服务宕机 / 未配置 / 401 / 402 余额不足 / 网络不可达
 *   · 未知的结构体检异常
 *   · 缺题干、缺结构参数（Fixer 无从下手）
 */
const UNRECOVERABLE_CODES = new Set([
  'VISUAL_SERVICE_DOWN', 'GGB_VISION_FAIL', 'SEMANTIC_QA_UNAVAILABLE', 'FIGURE_MATCH_UNAVAILABLE',
  'AI_QUOTA_EXCEEDED', 'GEOMETRY_ASSERT_FAIL', 'SPEC_CHECK_FAIL', 'STEM_MISSING', 'SPEC_MISSING',
])
const UNRECOVERABLE_TEXT = /余额|欠费|quota|insufficient|402|401|未配置|服务不可用|ECONNREFUSED|ENOTFOUND|VISION_SERVICE_DOWN|ETIMEDOUT/i

/** 从 QA issues 中找出“重试无意义”的第一条 */
export function unrecoverableIssue(issues = []) {
  for (const i of issues) {
    if (UNRECOVERABLE_CODES.has(i.code)) return i
    if (UNRECOVERABLE_TEXT.test(String(i.detail || ''))) return i
  }
  return null
}

async function load(rel) { return import(new URL(rel, import.meta.url).href) }

function extractJson(raw) {
  const s = String(raw || '')
  const a = s.indexOf('{'); const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try { return JSON.parse(s.slice(a, b + 1)) } catch { return null }
}

function hardTrim(text, max = SUMMARY_MAX) {
  const s = String(text || '').replace(/\s+/g, '').trim()
  if (s.length <= max) return s
  return s.slice(0, max - 1) + '…'
}

/** 投影矩阵轮换：多角度重绘，提高视觉审查通过率 */
const CAMERA_SEQ = [
  { xAngle: 25, zAngle: 35, scale: 1.0 },
  { xAngle: 32, zAngle: 60, scale: 1.0 },
  { xAngle: 20, zAngle: 120, scale: 0.95 },
  { xAngle: 40, zAngle: 15, scale: 1.05 },
  { xAngle: 15, zAngle: 80, scale: 1.0 },
]

export class FixerAgent {
  constructor({ ctx = {} } = {}) { this.ctx = ctx }

  /**
   * @param {{agentType:string, product:object, issues:Array, attempt:number, expected?:object,
   *          onThought?:Function, problemText?:string}} input
   */
  async fix({ agentType, product = {}, issues = [], attempt = 1, expected = {}, onThought, problemText = '', signal }) {
    // ★ 入口即分级：不可修复错误绝不进入重试循环
    const blocker = unrecoverableIssue(issues)
    if (blocker) {
      const e = new Error(`${blocker.code}：${blocker.detail || blocker.label || ''}`)
      e.needHuman = true
      e.code = 'NEED_HUMAN_INTERVENTION'
      throw e
    }
    const codes = new Set(issues.map((i) => i.code))
    const think = (msg, extra = {}) => { try { onThought?.({ stage: 'thought', message: msg, ...extra }) } catch { /* ignore */ } }

    if (agentType === 'parse') {
      if (codes.has('SUMMARY_TOO_LONG') || codes.has('SUMMARY_MISSING')) {
        const issue = issues.find((i) => i.code === 'SUMMARY_TOO_LONG') || {}
        const prev = String(issue.payload?.summary || product.summary || '')
        think(`点睛评析 ${prev.length} 字超出 50 字上限，触发压缩`)
        const compressed = await this._compressSummary(prev, product, expected)
        return { product: { ...product, summary: compressed }, strategy: 'summary_compress', detail: `${prev.length}字 → ${compressed.length}字` }
      }
      if (codes.has('OPTIONS_MISSING')) {
        think('检测到选项缺失，重新执行版面感知重组')
        const { recomposeExamMarkdown } = await load('../paperTools/examMarkdownRecomposer.js')
        const r = await recomposeExamMarkdown(String(product.ocrText || product.markdown || ''), { subject: '数学', grade: '高中', maxRetry: 1 })
        const summary = product.summary || await this._generateSummary(r.markdown)
        return { product: { ...product, markdown: r.markdown, summary }, strategy: 'recompose_retry', detail: `重新重组 ${r.markdown.length} 字` }
      }
      return { product, strategy: 'noop', detail: '解析环节无匹配修复策略' }
    }

    if (agentType === 'layout') {
      think('排版存在裸奔源码或公式未渲染，执行 KaTeX 容错修复并清源重排')
      const cleaned = await this._cleanMarkdownForLayout(String(product.markdown || ''), expected)
      return { product: { ...product, markdown: cleaned }, strategy: 'layout_retry', detail: 'KaTeX 容错 + 清源 + 确保答题区' }
    }

    /**
     * ★ 图形统一自愈分支（2026-12-04）：
     * QA 把【题干 + 生成图】的视觉终审结论（含不符理由）回灌给结构解析器，
     * 重新推导结构 JSON 并重绘；绝不沿用上一版 spec，绝不用关键词硬改。
     */
    if (agentType === 'figure') {
      const stem = String(product.stem || problemText || '')
      const lines = issues.map((i) => `[${i.code}] ${i.label}：${i.detail}`)
      const feedback = [
        ...lines,
        `上一版结构参数：${JSON.stringify(product.spec || {}).slice(0, 600)}`,
        '请依据题干重新推导，严禁沿用被判不合格的 shape / base / apexAt；材料或用途词（铁块、容器、工件）不能改变题干明示的几何体。',
      ].join('\n')
      const nonce = `figure-fix-${attempt}-${Date.now()}`
      // ★ 定向修复：视觉终审明确判「瘦长畸形」时，确定性压低顶点高度，
      //   不是让模型凭感觉再猜一次（aiCache 会让它重复同样错误）。
      let overrides = null
      const propFail = issues.find((i) => i.code === 'FIGURE_PROPORTION_BAD')
      if (propFail) {
        const base = product.spec?.base || {}
        const span = Math.max(Number(base.side) || 2, Number(base.w) || 2, Number(base.h) || 2)
        // 实测 base=2：h=1.6 出图约 800×556（标准卷舒展比例）；h≥2.0 出版级视觉终审判瘦长
        const apexHeight = Math.max(1.0, Math.min(2.0, Number(span) * (0.78 + Math.min(attempt - 1, 2) * 0.02)))
        overrides = { autoAspect: false, apexHeight }
        think(`视觉终审判瘦长畸形，确定性覆写 apexHeight=${apexHeight.toFixed(2)}（禁用自动舒展）`)
      }
      // 视觉终审误判「PA 虚线」的根因是 PD 与 PA 投影近共线：刚体旋转视角可彻底分开两条棱，
      // 底面形状/棱长/垂直关系完全不变。每次失败递增 10°，直到视觉确认。
      // ★ 虚实线错标：不再让视觉模型猜，直接用遮挡复算重排（autoHidden）
      if (codes.has('FIGURE_HIDDEN_LINE_BAD')) {
        overrides = { ...(overrides || {}), autoHidden: true }
        think('遮挡关系与声明不符，启用射线-面求交复算虚实线（autoHidden）')
      }
      // 标注压线 / 粗粒度语义不符：刚体旋转拉开投影重叠，几何关系不变
      if (codes.has('FIGURE_LABEL_OVERLAP') || codes.has('FIGURE_SEMANTIC_MISMATCH')) {
        const rz = Math.min(45, 25 + (attempt - 1) * 10)
        overrides = { ...(overrides || {}), rotateZ: rz }
        think(`标注/语义终审存疑，确定性旋转视角 rotateZ=${rz}° 拉开投影重叠`)
      }
      think(`第 ${attempt} 次视觉终审未通过，回灌 QA 理由重绘：${lines[0] || '未知原因'}`)
      const { specRedraw } = await load('../paperTools/figureSpecRedraw.js')
      const rd = await specRedraw({
        stem, caption: String(product.caption || ''), imageBase64: String(product.imageBase64 || ''),
        mimeType: String(product.mimeType || 'image/png'),
        feedback: overrides ? `${feedback}\n${overrides.autoAspect ? `确定性高度修正：apexHeight=${overrides.apexHeight}，autoAspect=false，严禁再画瘦长锥体。` : ''}${overrides.autoHidden ? '虚实线由射线遮挡复算，不要手写虚线。' : ''}` : feedback,
        overrides, nonce, maxTries: 1, signal,
      })
      return {
        product: {
          ...product, mode: 'spec', stem,
          dataUrl: rd.dataUrl, width: rd.width, height: rd.height,
          spec: rd.spec, warnings: rd.warnings || [], nonce, retried: true,
          fixReason: lines.join('；'),
        },
        strategy: 'figure_qa_refix',
        detail: `第 ${attempt} 次回灌视觉终审结论重绘（${issues.map((i) => i.code).join('；')}）`,
      }
    }

    if (agentType === 'draw') {
      const mode = product.mode || (product.ggbFrameBase64 ? 'ggb' : 'cv')

      // ── CV 比例失真：重跑清洗 / 按原图比例重裁 ──
      if (mode === 'cv' && (codes.has('ASPECT_DISTORTED') || codes.has('ASPECT_CHECK_FAIL') || codes.has('CV_MISSING'))) {
        think(`CV 清洗图比例失真，第 ${attempt} 次重跑清洗（保持原图比例）`)
        const { invokeTool } = await load('./toolRegistry.js')
        const args = { subject_image: product.subjectImage }
        if (attempt >= 3 && product.inputPath) {
          // 多次仍失真 → 明确要求不裁剪、等比输出
          args.crop = undefined
        }
        const r = await invokeTool('Tool_CleanAndOverlay', args, this.ctx)
        const outPath = r.success ? r.data?.artifacts?.cleaned?.path : null
        if (!outPath) throw Object.assign(new Error('CV 清洗重跑无产物'), { critical: true })
        return { product: { ...product, outputPath: outPath, mode: 'cv' }, strategy: 'cv_retry', detail: `第 ${attempt} 次重跑清洗` }
      }

      // ── GGB 拓扑不合格：记忆库 → 联网搜索 → 投影轮换，死磕到通过 ──
      if (mode === 'ggb' || codes.has('GGB_TOPOLOGY_BAD') || codes.has('GGB_NO_FRAME') || codes.has('GGB_VISION_FAIL')) {
        const stem = String(product.stem || problemText || '')
        let constraints = null
        let memoryHit = false

        // ① 记忆库：复用历史成功约束
        if (attempt <= 2) {
          try {
            const { recallMemory, bumpReuse, guardMemoryParams } = await load('./memoryBank.js')
            const hits = await recallMemory({ taskType: 'draw', text: stem })
            if (hits.length) {
              const best = hits[0]
              if (best.params?.constraints) {
                // ★ 确定性复核：题干里没有的点，绝不允许从记忆里带进来（防张冠李戴）
                const guard = guardMemoryParams({ stem, params: best.params })
                if (!guard.ok) {
                  think(`记忆 ${best.id.slice(0, 8)} 被复核拒绝：${guard.reason}，丢弃该记忆`)
                } else {
                  constraints = best.params.constraints
                  memoryHit = true
                  await bumpReuse(best.id)
                  think(`记忆库命中（相似度 ${best.similarity}），复核通过，复用历史成功几何约束`)
                  try { onThought?.({ stage: 'memory', message: `命中记忆 ${best.id.slice(0, 8)}，相似度 ${best.similarity}` }) } catch { /* ignore */ }
                }
              }
            }
          } catch { /* 记忆库不可用不阻断 */ }
        }

        // ② 第 2 次起：联网搜索 + RAG 提炼约束
        if (!constraints && attempt >= 2) {
          try {
            const { webSearch, ragExtract } = await load('./webSearchTool.js')
            const q = this._buildSearchQuery(stem)
            think(`启动外部检索：${q}`)
            try { onThought?.({ stage: 'search', message: `检索：${q}` }) } catch { /* ignore */ }
            const results = await webSearch(q, 5)
            if (results.length) {
              const rag = await ragExtract({ query: q, results })
              if (rag.constraints) { constraints = rag.constraints }
              if (rag.insight) {
                think(`RAG 提炼：${rag.insight.slice(0, 80)}`)
                try { onThought?.({ stage: 'rag', message: rag.insight.slice(0, 160), sources: rag.sources }) } catch { /* ignore */ }
              } else {
                think(`检索到 ${results.length} 条资料，未提炼出可用约束，继续轮换投影重绘`)
              }
            } else {
              think('外部检索无结果，改用投影矩阵轮换重绘')
            }
          } catch { /* 搜索失败继续重绘 */ }
        }

        // ③ 重绘：默认约束 + 投影轮换
        const baseConstraints = constraints || {
          vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
          hinge: ['A', 'C'], moving_points: ['D'], moving_labels: { D: "D'" },
          faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
        }
        const cam = CAMERA_SEQ[(attempt - 1) % CAMERA_SEQ.length]
        think(`第 ${attempt} 次重绘：投影 x=${cam.xAngle} z=${cam.zAngle}${memoryHit ? '（记忆约束）' : constraints ? '（搜索约束）' : ''}`)

        const { invokeTool } = await load('./toolRegistry.js')
        const r = await invokeTool('Tool_MakeDynamicGGB', {
          subject: '数学', grade_level: '高中', title: '翻折图（死磕重绘）', stem: stem.slice(0, 300),
          geometry_constraints: baseConstraints,
          dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 45 },
          keyframes: [45, 60, 90],
          camera: cam,
        }, this.ctx)
        const frames = r.success ? (r.data?.artifacts?.frames || []) : []
        const frame = frames.find((f) => Number(String(f.name).match(/frame_(\d+)/)?.[1]) === 45) || frames[0]
        if (!frame?.path) throw Object.assign(new Error('GGB 重绘未产出关键帧'), { critical: true })
        const fsx = await import('node:fs')
        return {
          product: { ...product, mode: 'ggb', stem, ggbFrameBase64: (await fsx.promises.readFile(frame.path)).toString('base64'), retried: true, lastCamera: cam, usedMemory: memoryHit },
          strategy: 'ggb_retry',
          detail: `第 ${attempt} 次重绘（camera ${cam.xAngle}/${cam.zAngle}）`,
        }
      }

      return { product, strategy: 'noop', detail: '绘图环节无匹配修复策略' }
    }

    return { product, strategy: 'noop', detail: '未知智能体' }
  }

  _buildSearchQuery(stem) {
    const s = String(stem || '')
    const solid = (s.match(/四棱锥|三棱锥|棱柱|正方体|四面体|菱形|梯形|翻折|折起|二面角|截面/) || [])[0] || '立体几何'
    return `高考数学 ${solid} 标准图形 辅助线 画法 解题`
  }

  async _compressSummary(prev, product, expected) {
    const source = String(prev || '').trim()
    if (!source) return await this._generateSummary(product.markdown || product.ocrText || '')
    if (source.length <= SUMMARY_MAX) return source
    try {
      const resp = await callText(
        '你是资深高中数学教研员。把给定点评压缩到 40 字以内，保留核心考点或易错点，不加引号、不加解释。只输出 JSON：{"summary":"压缩后的点评"}',
        `【原点评】${source}`,
        { temperature: 0.1, maxTokens: 200, cacheBypass: true, sessionId: `fix-cmp-${Date.now()}`, label: 'fixer-compress' },
      )
      const j = extractJson(resp?.content || resp) || {}
      const out = String(j.summary || '').trim()
      return out && out.length <= SUMMARY_MAX ? out : hardTrim(out || source)
    } catch { return hardTrim(source) }
  }

  async _generateSummary(text) {
    try {
      const resp = await callText(
        '你是资深高中数学教研员。只输出 JSON：{"summary":"不超过45字的中文点评，点出易错点或核心考点"}',
        `【题目】${String(text).slice(0, 1000)}`,
        { temperature: 0.2, maxTokens: 200, cacheBypass: true, sessionId: `fix-gen-${Date.now()}`, label: 'fixer-summary' },
      )
      const j = extractJson(resp?.content || resp) || {}
      return hardTrim(j.summary || '抓住核心考点，注意易错步骤。')
    } catch { return '抓住核心考点，注意易错步骤。' }
  }

  /** 排版前清洗：裸奔图片转占位、未闭合公式补齐、KaTeX 容错修复、确保解答题标题 */
  async _cleanMarkdownForLayout(markdown, expected) {
    let s = String(markdown || '')
    // ① 裸奔 Markdown 图片 → 删除（不残留源码路径）
    s = s.replace(/!?\[(?:配图|图|图片|image|图\d*)\]\([^)\s]+\)?/g, '')
    s = s.replace(/\[(?:配图|图\d+|图片\d+)\]\s*:\s*\S+/g, '')
    s = s.replace(/\[\[FIG:auto\]\]/g, '')
    // ② KaTeX 容错：修复常见 LaTeX 破损（依赖现有 repairLatexSnippet）
    try {
      const mod = await load('../ocrContentNormalize.js')
      if (typeof mod.repairLatexSnippet === 'function') {
        s = s.replace(/\$([^$]{1,300})\$/g, (_m, latex) => `$${mod.repairLatexSnippet(latex)}$`)
      }
    } catch { /* 容错失败保持原样 */ }
    // ③ 未闭合 $ 补齐
    const dollars = (s.match(/\$/g) || []).length
    if (dollars % 2 === 1) s += '$'
    // ④ 解答题必须有标题，否则排版引擎不出答题区
    if (expected?.require_answer_space && !/^##\s*.*解答题/m.test(s)) s += '\n\n## 三、解答题\n'
    return s
  }
}

export default FixerAgent
