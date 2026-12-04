/**
 * toolRegistry.js —— 华祺云师AI 统一工具注册中心
 * ------------------------------------------------------------------
 * 把现有 HTTP 接口与 store 函数抽象成大模型可直接调用的标准 Tool。
 *
 * 铁律：
 *   1. 身份字段（user_id / teacher_id / parent_user_id / student_user_id）永远由后端从 token 反查，
 *      模型传入的一律剥离；Agent 无法伪造身份或越权。
 *   2. 所有 Tool 统一响应 { success, data, error, trace_id }。
 *   3. 写 Tool 尽量幂等；失败返回可读中文错误，绝不静默伪造数据。
 */
import fs from 'fs/promises'
import path from 'path'

const API_BASE = process.env.AGENT_INTERNAL_API_BASE || 'http://127.0.0.1:3001'
const IDENTITY_KEYS = new Set(['user_id', 'teacher_id', 'parent_user_id', 'student_user_id', 'actor_id', 'owner_id'])
const registry = new Map()

export class ToolError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'ToolError'
    this.code = code
    this.details = details
  }
}

function cleanArgs(args) {
  const out = { ...(args || {}) }
  for (const k of Object.keys(out)) if (IDENTITY_KEYS.has(k)) delete out[k]
  return out
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function slug(s) {
  return String(s || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'tool'
}

const ARTIFACT_MIME = {
  pdf: 'application/pdf', png: 'image/png', ggb: 'application/vnd.geogebra.file',
  html: 'text/html; charset=utf-8', zip: 'application/zip', jsonl: 'application/x-ndjson',
  json: 'application/json; charset=utf-8',
}

async function writeArtifact(ctx, kind, buffer, ext) {
  const dir = ctx?.artifactDir
  if (!dir) return null
  await fs.mkdir(dir, { recursive: true })
  // 文件名前缀绑定登录用户：下载接口据此校验归属，杜绝越权下载他人产物。
  const owner = slug(ctx.userId || 'anonymous')
  const name = `${owner}_${slug(ctx.traceId || 'agent')}_${slug(kind)}_${Date.now()}.${ext}`
  const filePath = path.join(dir, name)
  await fs.writeFile(filePath, buffer)
  return {
    path: filePath,
    name,
    bytes: buffer.length,
    media_type: ARTIFACT_MIME[ext] || 'application/octet-stream',
    download_url: `/api/agent/artifacts/${encodeURIComponent(name)}`,
  }
}

/** 供下载接口复用：与 writeArtifact 完全一致的归属前缀算法 */
export function artifactOwnerSlug(userId) { return slug(userId || 'anonymous') }

/** 供受控 Tool 链写入产物（Tiptap / 中间 JSON 等） */
export async function writeToolArtifact(ctx, kind, buffer, ext) {
  return writeArtifact(ctx, kind, Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer)), ext)
}

/** 通用内部 HTTP 适配器：统一带 Bearer token，统一拆信封 */
function httpTool({ method = 'POST', path: pathFn, query: queryFn, body: bodyFn, label = '' }) {
  return async (args, ctx) => {
    const p = typeof pathFn === 'function' ? pathFn(args) : pathFn
    const q = typeof queryFn === 'function' ? queryFn(args) : queryFn
    const qs = q && Object.keys(q).length ? '?' + new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)])) : ''
    const body = typeof bodyFn === 'function' ? bodyFn(args, ctx) : bodyFn
    const httpMethod = typeof method === 'function' ? method(args) : method
    const headers = { Authorization: `Bearer ${ctx.token || ''}` }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const resp = await fetch(`${API_BASE}${p}${qs}`, {
      method: httpMethod,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(120000),
    })
    const text = await resp.text()
    let json
    try { json = JSON.parse(text) } catch { throw new ToolError('BAD_RESPONSE', `${label || p} 返回非 JSON：${text.slice(0, 200)}`) }
    if (!resp.ok || json.success === false) {
      throw new ToolError('HTTP_' + resp.status, json.message || json.error || `${label || p} 调用失败（HTTP ${resp.status}）`)
    }
    const { success, message, ...data } = json
    return data
  }
}

function defineTool(name, def) {
  if (!/^Tool_[A-Z][A-Za-z0-9]*$/.test(name)) throw new Error(`非法 Tool 名称：${name}`)
  if (!def?.parameters || def.parameters.type !== 'object') throw new Error(`${name} 缺少 JSON Schema`)
  registry.set(name, {
    name,
    description: def.description || name,
    parameters: def.parameters,
    required_role: def.required_role || 'any',
    aliases: def.aliases || [],
    handler: def.handler || (async () => { throw new ToolError('NOT_WIRED', `${name} 已注册但尚未接线到具体接口`) }),
  })
}

const SCOPE = {
  subject: { type: 'string', description: '学科（全学科通用参数）', enum: ['数学', '物理', '化学', '语文', '英语', '生物', '历史', '地理', '政治'] },
  grade_level: { type: 'string', description: '学段', enum: ['小学', '初中', '高中'] },
  province: { type: 'string', description: '省份，决定政策规则库分区' },
}
const scopeProps = (extra) => ({ ...SCOPE, ...(extra || {}) })

// ───────────────────────── L0 数据与检索层 ─────────────────────────

defineTool('Tool_SearchQuestions', {
  description: '按学科、知识点、难度、关键词检索题库。适用于数学/物理/化学/语文等所有学科；返回 items 数组，含题目 id、题干 HTML、答案与解析。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      keyword: { type: 'string', description: '题干关键词' },
      knowledge_points: { type: 'array', items: { type: 'string' }, description: '知识点/薄弱点，多选 OR' },
      type: { type: 'string', enum: ['选择题', '填空题', '解答题', '实验题', '论述题'] },
      difficulty: { type: 'string', enum: ['基础', '中等', '较难'] },
      year: { type: 'integer' },
      limit: { type: 'integer', default: 10, minimum: 1, maximum: 50 },
    }),
    required: ['subject', 'grade_level'],
  },
  handler: async (args, ctx) => {
    const { searchQuestionsDeep } = await import('../teacher/questionFilterStore.js')
    const diff = args.difficulty === '较难' ? '拔高' : args.difficulty
    const r = await searchQuestionsDeep({
      teacherId: ctx.userId || '',
      keyword: args.keyword || '',
      knowledgePoints: args.knowledge_points || [],
      subject: args.subject,
      grade: ['高一', '高二', '高三', '七年级', '八年级', '九年级'].includes(args.grade_level) ? args.grade_level : undefined,
      type: args.type,
      difficulty: diff,
      year: args.year,
      page: 1,
      pageSize: Math.min(50, Math.max(1, Number(args.limit) || 10)),
    })
    ctx.stepResults = ctx.stepResults || {}
    ctx.stepResults.lastSearchQuestions = r
    return { items: r.items || [], total: r.total || 0, highlight: r.highlight || '' }
  },
})

defineTool('Tool_GetFilterOptions', {
  description: '获取真实题库筛选项：题型、难度、年份、地区、知识点树。',
  parameters: { type: 'object', properties: scopeProps({}), required: [] },
  handler: async () => {
    const m = await import('../teacher/questionFilterStore.js')
    return { options: await m.getQuestionFilterOptions() }
  },
})

defineTool('Tool_GetQuestionDetail', {
  description: '按 id 获取单道题的完整题干、选项、答案、解析与来源。',
  parameters: { type: 'object', properties: { question_id: { type: 'string' } }, required: ['question_id'] },
  handler: async (args, ctx) => {
    const m = await import('../teacher/questionBankStore.js')
    const q = await m.getQuestion(ctx.userId || '', String(args.question_id))
    if (!q) throw new ToolError('NOT_FOUND', '题目不存在或无权访问')
    return { question: q }
  },
})

defineTool('Tool_SearchPolicy', {
  description: '按省份/学段/学科检索官方政策与选科硬约束。province=全国 的条款自动叠加，不使用其他省份数据冒充。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      selected_subjects: { type: 'array', items: { type: 'string' } },
      target_colleges: { type: 'array', items: { type: 'object' } },
    }),
    required: ['province'],
  },
  handler: async (args) => {
    const m = await import('../teacher/policyRetrieval.js')
    return await m.retrievePolicy(args)
  },
})

defineTool('Tool_ValidatePolicy', {
  description: '用官方政策条款硬校验规划是否合规，返回 violations 与 action。',
  parameters: {
    type: 'object',
    properties: { plan: { type: 'object' }, profile: { type: 'object' }, retrieval: { type: 'object' } },
    required: ['plan'],
  },
  handler: async (args) => {
    const m = await import('../teacher/policyRetrieval.js')
    const retrieval = args.retrieval || await m.retrievePolicy(args.profile || {})
    return m.enforcePolicy(args.plan, retrieval, args.profile || {}, null)
  },
})

defineTool('Tool_GetStudentDetail', {
  description: '获取我名下学生的学情详情（雷达、错题、规划）。身份由 token 反查，未绑定返回错误，绝不泄露他人数据。',
  parameters: {
    type: 'object',
    properties: { student_name: { type: 'string' }, student_user_id: { type: 'string' }, profile_id: { type: 'string' } },
    required: [],
  },
  handler: async (args, ctx) => {
    const detail = await resolveStudentDetail(args, ctx)
    return detail
  },
})

defineTool('Tool_GetNotifications', {
  description: '获取当前登录用户的通知列表与未读数。',
  parameters: {
    type: 'object',
    properties: { unread_only: { type: 'boolean' }, limit: { type: 'integer', default: 30 } },
    required: [],
  },
  handler: async (args, ctx) => {
    const m = await import('../teacher/notificationStore.js')
    const list = await m.listNotifications(ctx.userId, { limit: Math.min(100, Number(args.limit) || 30), unreadOnly: !!args.unread_only })
    return { notifications: list, unread: await m.unreadCount(ctx.userId) }
  },
})

// ───────────────────────── L1 生成与创作层 ─────────────────────────

defineTool('Tool_GenerateLayout', {
  description: '把 HTML 内容排成 A4 讲义或试卷并导出真实矢量 PDF。可传 content，或传 question_ids 由系统自动组版；产物保存到服务器并返回路径。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      content: { type: 'string', description: 'Tiptap/HTML 正文；> " & 需已转义' },
      question_ids: { type: 'array', items: { type: 'string' }, description: '上一步检索到的题目 id，自动组版' },
      from_search: { type: 'boolean', description: 'true=自动使用最近一次 Tool_SearchQuestions 的结果' },
      title: { type: 'string' },
      template_type: { type: 'string', enum: ['handout', 'exam'], default: 'handout' },
      show_analysis_label: { type: 'boolean', default: true },
      return_base64: { type: 'boolean', default: false },
    }),
    required: ['template_type', 'subject', 'grade_level'],
  },
  handler: async (args, ctx) => {
    const html = await composeContent(args, ctx)
    const m = await import('../paperTools/handoutStudioPdf.js')
    const buffer = await m.generateHandoutPdf({
      html,
      title: args.title || `${args.subject || '全科'}讲义`,
      template: args.template_type === 'exam' ? 'exam' : 'handout',
      showAnalysisLabel: args.show_analysis_label !== false,
    })
    const artifact = await writeArtifact(ctx, args.template_type === 'exam' ? 'exam' : 'handout', buffer, 'pdf')
    const out = { artifact, bytes: buffer.length, title: args.title || '', template_type: args.template_type }
    if (args.return_base64) out.pdf_base64 = buffer.toString('base64')
    return out
  },
})

defineTool('Tool_RenderExamLayout', {
  description: '【对话式排版·试卷专用】把标准 Markdown 试卷渲染成专业版面并导出 PDF：支持 A4/A3、单栏/双栏、主题色（如绿色标题）、字号、解答题答题空白区；选项自动 2×2 网格对齐，缺图自动输出「⚠️ 图形缺失，请老师核对」占位且不阻断整卷。也可传 raw_text + recompose=true 先把 OCR 散乱文本交给大模型重组成标准 Markdown 再排版。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      markdown: { type: 'string', description: '标准 Markdown 试卷（# 试卷名称、## 大题、1. 题干、A./B./C./D. 选项）' },
      raw_text: { type: 'string', description: 'OCR 原始散乱文本；当 markdown 为空且 recompose=true 时由大模型重组' },
      recompose: { type: 'boolean', description: 'true=先把 raw_text 交给大模型重组成标准 Markdown', default: false },
      layout: {
        type: 'object',
        description: '版式：{ columns:1|2, paperSize:"A4"|"A3", titleColor:"#0f7b4f", accentColor:"#0f7b4f", fontSize:"五号"|"小四"|"四号", answerSpace:"none"|"small"|"medium"|"large" }',
        properties: {
          columns: { type: 'integer', enum: [1, 2], description: '分栏数：1=单栏，2=双栏' },
          paperSize: { type: 'string', enum: ['A4', 'A3'] },
          titleColor: { type: 'string', description: '标题颜色，如绿色 #0f7b4f' },
          accentColor: { type: 'string', description: '题号/大题标题强调色' },
          fontSize: { type: 'string', enum: ['五号', '小四', '四号'] },
          answerSpace: { type: 'string', enum: ['none', 'small', 'medium', 'large'], description: '解答题答题空白区高度' },
        },
      },
      figures: { type: 'array', description: '可选 [{ id, dataUrl, caption }]；缺 dataUrl 自动占位', items: { type: 'object' } },
      title: { type: 'string' },
      return_base64: { type: 'boolean', default: false },
    }),
    required: ['subject', 'grade_level'],
  },
  handler: async (args, ctx) => {
    let md = String(args.markdown || '').trim()
    let recomposeAudit = null
    if (!md && args.raw_text && args.recompose) {
      const rec = await import('../paperTools/examMarkdownRecomposer.js')
      const r = await rec.recomposeExamMarkdown(args.raw_text, {
        title: args.title, subject: args.subject, grade: args.grade_level,
      })
      md = r.markdown
      recomposeAudit = r.audit
      ctx.stepResults = ctx.stepResults || {}
      ctx.stepResults.lastRecomposedMarkdown = md
    }
    if (!md) throw new ToolError('EMPTY_CONTENT', '试卷内容为空：请提供 markdown，或 raw_text + recompose=true')

    const layout = args.layout && typeof args.layout === 'object' ? args.layout : {}
    const engine = await import('../paperTools/examLayoutEngine.js')
    const buffer = await engine.generateExamPdf({
      markdown: md,
      figures: Array.isArray(args.figures) ? args.figures : [],
      title: args.title || '试卷',
      layout,
    })
    const artifact = await writeArtifact(ctx, 'exam', buffer, 'pdf')
    const out = {
      artifact, bytes: buffer.length, title: args.title || '试卷',
      layout_applied: { ...engine.DEFAULT_LAYOUT, ...layout },
      recompose_audit: recomposeAudit,
      question_count: (md.match(/^\s*\d{1,3}\s*[.．、]/gm) || []).length,
    }
    if (args.return_base64) out.pdf_base64 = buffer.toString('base64')
    return out
  },
})

defineTool('Tool_SaveDocument', {
  description: '把讲义/试卷 HTML 存入教师个人文档库（永不写回公共题库），支持乐观锁。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      title: { type: 'string' }, blocks_html: { type: 'string' }, template: { type: 'string' },
      expected_updated_at: { type: 'string' }, document_id: { type: 'string' },
    }),
    required: ['title', 'blocks_html'],
  },
  handler: httpTool({
    path: (a) => a.document_id ? `/api/teacher/handout-documents/${encodeURIComponent(a.document_id)}` : '/api/teacher/handout-documents',
    method: (a) => (a.document_id ? 'PATCH' : 'POST'),
    body: (a) => cleanArgs(a),
    label: '保存文档',
  }),
})

defineTool('Tool_GenerateExam', {
  description: '按题目 id、难度曲线生成试卷（HTML/DOCX/PDF）。',
  parameters: {
    type: 'object',
    properties: scopeProps({ question_ids: { type: 'array', items: { type: 'string' } }, difficulty_curve: { type: 'string' }, template_type: { type: 'string' } }),
    required: ['subject', 'grade_level', 'question_ids'],
  },
  handler: httpTool({ path: '/api/teacher/exam-builder', method: 'POST', body: (a) => cleanArgs(a), label: '生成试卷' }),
})

defineTool('Tool_DrawGeometry', {
  description: '生成严谨教学图（平面/立体/函数/物理受力/化学装置）。自然语言 → 几何 DSL → 本地渲染器出 PNG，坐标由代码精确计算。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      description: { type: 'string', description: '图形描述或题目文本' },
      diagram_type: { type: 'string', enum: ['plane', 'solid', 'function', 'physics_diagram', 'chemistry_apparatus'] },
      ggb_xml: { type: 'string' },
      style: { type: 'string', enum: ['exam', 'handout', 'sketch'], default: 'exam' },
      output_format: { type: 'string', enum: ['png', 'xml', 'both'], default: 'png' },
    }),
    required: ['description', 'diagram_type', 'subject'],
  },
  handler: async (args, ctx) => {
    const m = await import('./geometryTool.js')
    const r = await m.drawGeometry(args)
    const base64 = r.png_data_url.split(',')[1] || ''
    const artifact = await writeArtifact(ctx, 'geometry', Buffer.from(base64, 'base64'), 'png')
    return { ...r, png_data_url: undefined, artifact, image_base64_length: base64.length }
  },
})

// ───────────────────────── 动静双轨几何引擎 ─────────────────────────

defineTool('Tool_GetQuestionVertices', {
  description: '从题目配图（data URL / base64 / 本地路径）中用 OpenCV 自动提取精准顶点像素坐标，并返回带编号的标注图。供后续建系、辅助线叠加使用；AI 不需要吐坐标。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      subject_image: { type: 'string', description: '题图：base64 / data:image/png;base64,... / 本地文件路径' },
      crop: { type: 'array', items: { type: 'integer' }, description: '可选 [x0,y0,x1,y1] 裁切（多图并排时取单题图）' },
    }),
    required: ['subject_image'],
  },
  handler: async (args, ctx) => {
    const m = await import('./figureAgentTools.js')
    const r = m.runCvFigureTool('vertices', { subject_image: args.subject_image, crop: args.crop })
    const numbered = Buffer.from(r.numbered_image_base64 || '', 'base64')
    const artifact = numbered.length ? await writeArtifact(ctx, 'vertices_numbered', numbered, 'png') : null
    return {
      vertices: r.vertices,
      count: r.vertices.length,
      width: r.width,
      height: r.height,
      diagnostics: r.diagnostics,
      artifact,
      note: '先用返回的编号图做字母→编号语义绑定，再把绑定传给 Tool_CleanAndOverlay',
    }
  },
})

defineTool('Tool_CleanAndOverlay', {
  description: '静态几何轨：无损清洗卷面原图（白底黑线、噪点清理、线条加深），并按 AI 解析需求叠加红色虚线辅助线。坐标来自 CV 提点与字母绑定，禁止模型直接给坐标。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      subject_image: { type: 'string', description: '题图：base64 / data URL / 本地路径' },
      crop: { type: 'array', items: { type: 'integer' }, description: '可选 [x0,y0,x1,y1]' },
      vertex_binding: { type: 'object', description: '字母→顶点编号映射，如 {"A":3,"C":5}', additionalProperties: { type: 'integer' } },
      auxiliary_lines: {
        type: 'array',
        description: '辅助线列表，每项 {from,to,color?}，字母必须来自 vertex_binding',
        items: {
          type: 'object',
          properties: {
            from: { type: 'string' }, to: { type: 'string' },
            color: { type: 'array', items: { type: 'integer' }, description: 'RGB，默认红色' },
          },
          required: ['from', 'to'],
        },
      },
    }),
    required: ['subject_image'],
  },
  handler: async (args, ctx) => {
    const m = await import('./figureAgentTools.js')
    const r = m.runCvFigureTool('clean_overlay', {
      subject_image: args.subject_image,
      crop: args.crop,
      vertex_binding: args.vertex_binding,
      auxiliary_lines: args.auxiliary_lines || [],
    })
    const cleaned = Buffer.from(r.cleaned_image_base64 || '', 'base64')
    const overlay = Buffer.from(r.overlay_image_base64 || '', 'base64')
    return {
      vertices: r.vertices,
      drawn_lines: r.drawn_lines,
      diagnostics: r.diagnostics,
      artifacts: {
        cleaned: await writeArtifact(ctx, 'figure_cleaned', cleaned, 'png'),
        overlay: await writeArtifact(ctx, 'figure_overlay', overlay, 'png'),
      },
      note: '底图保持原图比例与拓扑；辅助线像素级对齐 CV 顶点',
    }
  },
})

defineTool('Tool_MakeDynamicGGB', {
  description: '动态几何轨：按几何约束与动态参数生成可交互 GGB 3D 滑动条模型（ZIP .ggb）、网页预览 HTML 与关键帧 PNG。适用于翻折、动点、旋转、轨迹、含参变化题。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      geometry_constraints: {
        type: 'object',
        description: '顶点坐标、折痕/旋转轴、动点、固定面与运动面',
      },
      dynamic_params: {
        type: 'object',
        description: '滑动条参数 {name,min,max,step,default}',
      },
      keyframes: { type: 'array', items: { type: 'number' }, description: '关键帧角度，默认 [0,45,90]' },
      camera: { type: 'object', description: '可选 {xAngle,zAngle,scale}' },
      title: { type: 'string', description: '讲义标题，可选' },
      stem: { type: 'string', description: '题干（插入讲义），可选' },
    }),
    required: ['geometry_constraints', 'dynamic_params'],
  },
  handler: async (args, ctx) => {
    const m = await import('../paperTools/dynamicGgb.js')
    const r = await m.makeDynamicGgb({
      geometry_constraints: args.geometry_constraints,
      dynamic_params: args.dynamic_params,
      keyframes: args.keyframes && args.keyframes.length ? args.keyframes : [0, 45, 90],
      camera: args.camera,
      include_preview: true,
    })
    const artifacts = {
      ggb: await writeArtifact(ctx, 'dynamic_ggb', r.ggbBuffer, 'ggb'),
      preview: await writeArtifact(ctx, 'dynamic_preview', Buffer.from(r.previewHtml || '', 'utf8'), 'html'),
      frames: [],
    }
    for (const f of r.frames) {
      artifacts.frames.push(await writeArtifact(ctx, `dynamic_frame_${f.angle}`,
        Buffer.from(f.pngBase64, 'base64'), 'png'))
    }
    const handoutHtml = m.makeDynamicHandoutHtml({
      title: args.title, stem: args.stem, frames: r.frames,
      previewUrl: artifacts.preview?.download_url || '#',
    })
    artifacts.handout = await writeArtifact(ctx, 'dynamic_handout',
      Buffer.from(handoutHtml, 'utf8'), 'html')
    return {
      artifacts,
      keyframes: r.frames.map((f) => f.angle),
      animation: r.diagnostics.built.animation,
      objects: r.diagnostics.objects,
      note: '在讲义中插入关键帧并在图下放动态演示链接/二维码；网页端嵌入 preview HTML',
    }
  },
})

defineTool('Tool_GenerateVariant', {
  description: '基于题目生成同知识点变式题。',
  parameters: {
    type: 'object',
    properties: scopeProps({ question_id: { type: 'string' }, count: { type: 'integer', default: 3 }, difficulty: { type: 'string' } }),
    required: ['question_id'],
  },
  handler: httpTool({
    path: (a) => `/api/teacher/questions/${encodeURIComponent(a.question_id)}/ai/variant`,
    method: 'POST',
    body: () => ({}),
    label: '生成变式题',
  }),
})

defineTool('Tool_ExplainQuestion', {
  description: '生成题目解析，可面向教师或学生，输出带 LaTeX。',
  parameters: {
    type: 'object',
    properties: scopeProps({ question_id: { type: 'string' }, audience: { type: 'string', enum: ['teacher', 'student'] }, depth: { type: 'string' } }),
    required: ['question_id'],
  },
  handler: httpTool({
    path: (a) => `/api/teacher/questions/${encodeURIComponent(a.question_id)}/ai/explanation`,
    method: 'POST',
    body: () => ({}),
    label: '生成解析',
  }),
})

defineTool('Tool_GeneratePlan', {
  description: '基于学生档案生成学涯规划（政策 RAG 硬约束 + AI 起草）。',
  parameters: {
    type: 'object',
    properties: scopeProps({ profile_id: { type: 'string' }, profile: { type: 'object' }, correction_reason: { type: 'string' } }),
    required: [],
  },
  handler: async (args, ctx) => {
    const store = await import('../teacher/studyPlanStore.js')
    let profile = args.profile_id ? await store.getProfile(ctx.userId, String(args.profile_id)) : null
    if (!profile && args.profile) profile = await store.createProfile(ctx.userId, args.profile)
    if (!profile) throw new ToolError('NO_PROFILE', '缺少学生档案：请提供 profile_id 或 profile')
    const gen = await import('../teacher/studyPlanGenerator.js')
    const draft = await gen.generatePlan(profile, { userId: ctx.userId, correctionReason: args.correction_reason || '' })
    const saved = await store.createPlanWithNodes(ctx.userId, {
      student_id: profile.id,
      plan_type: 'score',
      title: draft.title,
      target: draft.target,
      constraints: {
        budget_monthly: profile.family_context?.budget_monthly || 0,
        anxiety_level: profile.subjective_state?.anxiety_level || 3,
        weekly_hours: profile.subjective_state?.study_hours_week || 10,
        policy_check: { action: draft.policy_action || 'none', violations: draft.policy_violations || [], sources: draft.policy_sources || [] },
      },
      roadmap_summary: draft.roadmap_summary,
      strategy_note: draft.strategy_note,
      generated_by: draft.generated_by || 'ai',
      ai_model: 'deepseek',
      nodes: draft.nodes,
    })
    return { ...saved, policy_action: draft.policy_action, generated_by: draft.generated_by }
  },
})

defineTool('Tool_RegeneratePlan', {
  description: '按用户意见重新推演规划，意见自动沉淀为纠错语料并注入下一版 Prompt。',
  parameters: {
    type: 'object',
    properties: { plan_id: { type: 'string' }, reason: { type: 'string' } },
    required: ['plan_id', 'reason'],
  },
  handler: httpTool({
    path: (a) => `/api/study-plan/regenerate/${encodeURIComponent(a.plan_id)}`,
    method: 'POST',
    body: (a) => ({ reason: a.reason, plan_type: a.plan_type }),
    label: '重新推演规划',
  }),
})

defineTool('Tool_GenerateRemedy', {
  description: '针对规划节点与薄弱知识点生成巩固微卷。',
  parameters: {
    type: 'object',
    properties: scopeProps({ node_id: { type: 'string' }, weak_topics: { type: 'array', items: { type: 'string' } } }),
    required: ['node_id'],
  },
  handler: httpTool({ path: (a) => `/api/parent/nodes/${encodeURIComponent(a.node_id)}/remedy`, method: 'POST', body: () => ({}), label: '生成微卷' }),
})

defineTool('Tool_AnalyzePaper', {
  description: '上传答题卡图片做真实判分与薄弱知识点诊断，自动触发规划飞轮。',
  parameters: {
    type: 'object',
    properties: scopeProps({ answer_images: { type: 'array', items: { type: 'string' } }, student_id: { type: 'string' } }),
    required: ['answer_images'],
  },
  handler: httpTool({ path: '/api/student/paper-analysis', method: 'POST', body: (a) => cleanArgs(a), label: '试卷诊断' }),
})

defineTool('Tool_GenerateTextbook', {
  description: '按学科、学段、章节生成教案/讲义任务。',
  parameters: {
    type: 'object',
    properties: scopeProps({ chapter_list: { type: 'array', items: { type: 'string' } }, difficulty: { type: 'string' }, title: { type: 'string' } }),
    required: ['subject', 'grade_level', 'chapter_list'],
  },
  handler: httpTool({
    path: '/api/teacher/textbook/generate',
    method: 'POST',
    body: (a) => {
      const chapters = Array.isArray(a.chapter_list) ? a.chapter_list : []
      return {
        fileName: a.title || 'AI 教案',
        sourceType: 'md',
        content: chapters.map((c, i) => `## ${i + 1}. ${c}`).join('\n\n') || String(a.content || ''),
        withExerciseAnswers: true,
      }
    },
    label: '生成教案',
  }),
})

// ───────────────────────── L2 工作流层 ─────────────────────────

defineTool('Tool_CreateAssignment', {
  description: '把题目或微卷布置给学生（生成真实作业）。',
  parameters: {
    type: 'object',
    properties: scopeProps({ node_id: { type: 'string' }, title: { type: 'string' }, question_ids: { type: 'array', items: { type: 'string' } }, source: { type: 'string' } }),
    required: ['title', 'question_ids'],
  },
  handler: async (args, ctx) => {
    if (args.node_id) {
      return httpTool({
        path: (a) => `/api/parent/nodes/${encodeURIComponent(a.node_id)}/self-assign`,
        method: 'POST',
        body: (a) => ({ title: a.title, question_ids: a.question_ids }),
        label: '布置作业',
      })(args, ctx)
    }
    return httpTool({ path: '/api/teacher/tasks/create', method: 'POST', body: (a) => cleanArgs(a), label: '布置作业' })(args, ctx)
  },
})

defineTool('Tool_UpdateNodeStatus', {
  description: '更新规划节点状态与实际分数；红灯自动通知家长。',
  parameters: {
    type: 'object',
    properties: { node_id: { type: 'string' }, status: { type: 'string' }, metric_current: { type: 'number' } },
    required: ['node_id', 'status'],
  },
  handler: async (args, ctx) => {
    const m = await import('../teacher/studyPlanStore.js')
    const node = await m.updateNodeStatus(ctx.userId, String(args.node_id), {
      status: args.status,
      metric_current: args.metric_current,
    })
    return { node }
  },
})

defineTool('Tool_ManageBinding', {
  description: '绑定/解绑家长或老师；角色守卫禁止把教师绑成学生，禁止自绑。',
  parameters: {
    type: 'object',
    properties: { action: { type: 'string', enum: ['bind', 'unbind'] }, bind_code: { type: 'string' }, role: { type: 'string' }, binding_id: { type: 'string' } },
    required: ['action'],
  },
  handler: httpTool({
    path: (a) => a.action === 'unbind' ? `/api/parent/bindings/${encodeURIComponent(a.binding_id)}` : '/api/parent/bindings',
    method: (a) => a.action === 'unbind' ? 'DELETE' : 'POST',
    body: (a) => ({ bindCode: a.bind_code, relation: a.role }),
    label: '绑定管理',
  }),
})

defineTool('Tool_CreateNotification', {
  description: '给当前登录用户创建一条通知（幂等，用于 Agent 回执）。身份不可伪造。',
  parameters: {
    type: 'object',
    properties: { type: { type: 'string' }, title: { type: 'string' }, content: { type: 'string' }, link: { type: 'string' }, dedupe_key: { type: 'string' } },
    required: ['title', 'content'],
  },
  handler: async (args, ctx) => {
    const m = await import('../teacher/notificationStore.js')
    const id = await m.createNotification({ user_id: ctx.userId, type: args.type || 'agent_result', title: args.title, content: args.content, link: args.link || '', dedupe_key: args.dedupe_key || null })
    return { notification_id: id }
  },
})

defineTool('Tool_MarkNotificationRead', {
  description: '标记当前用户通知为已读。',
  parameters: {
    type: 'object',
    properties: { notification_ids: { type: 'array', items: { type: 'string' } }, all: { type: 'boolean' } },
    required: [],
  },
  handler: async (args, ctx) => {
    const m = await import('../teacher/notificationStore.js')
    const ids = args.all ? await m.listNotifications(ctx.userId, { limit: 100 }).then((r) => r.map((x) => x.id)) : (args.notification_ids || [])
    return { marked: await m.markRead(ctx.userId, ids) }
  },
})

defineTool('Tool_SavePrivateQuestion', {
  description: '把题目存入教师私有资源库（永不写回公共题库）。',
  parameters: {
    type: 'object',
    properties: scopeProps({ content_html: { type: 'string' }, analysis_html: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } }, title: { type: 'string' } }),
    required: ['content_html'],
  },
  handler: httpTool({
    path: '/api/teacher/private-items',
    method: 'POST',
    body: (a) => ({
      kind: 'question',
      title: a.title || 'AI 私有题',
      content_html: a.content_html,
      questions: [],
      subject: a.subject || '数学',
      meta: { analysis_html: a.analysis_html || '', tags: a.tags || [], source: 'agent' },
    }),
    label: '存私有题',
  }),
})

defineTool('Tool_DistributeResource', {
  description: '把私有题/资源分发给班级或学生。',
  parameters: {
    type: 'object',
    properties: { resource_id: { type: 'string' }, class_ids: { type: 'array', items: { type: 'string' } }, student_ids: { type: 'array', items: { type: 'string' } } },
    required: ['resource_id'],
  },
  handler: httpTool({
    path: (a) => `/api/teacher/private-items/${encodeURIComponent(a.resource_id)}/distribute`,
    method: 'POST',
    body: (a) => ({ studentIds: a.student_ids || a.studentIds || [] }),
    label: '分发资源',
  }),
})

defineTool('Tool_RecordCorrection', {
  description: '静默记录用户对 AI/编辑器产出的修正，供私有模型微调。失败必须被吞掉。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      action_type: { type: 'string', enum: ['geometry_redraw', 'formula_edit', 'plan_reject', 'plan_regenerate', 'question_fix'] },
      before_content: { type: 'string' }, after_content: { type: 'string' }, reason: { type: 'string' },
      context_type: { type: 'string' }, context_id: { type: 'string' },
    }),
    required: ['action_type'],
  },
  handler: async (args, ctx) => {
    const m = await import('../teacher/userCorrectionStore.js')
    const saved = await m.createCorrection(ctx.userId || '', cleanArgs(args))
    return { saved: !!saved }
  },
})

// ───────────────────────── L3 系统层 ─────────────────────────

defineTool('Tool_CallAI', {
  description: '已有 AI 编排入口（fallback）。必须带 label 以便缓存与熔断观测。',
  parameters: {
    type: 'object',
    properties: { task_type: { type: 'string', enum: ['photo-search', 'exam-builder', 'education-planning', 'diagnosis'] }, label: { type: 'string' }, payload: { type: 'object' } },
    required: ['task_type', 'label'],
  },
  handler: httpTool({
    path: '/api/ai/orchestrate',
    method: 'POST',
    body: (a) => ({ taskType: a.task_type, input: a.payload || {} }),
    label: 'AI 编排',
  }),
})

defineTool('Tool_GetAICacheHealth', {
  description: '查看 AI 缓存命中与熔断健康度，供 Agent 决定降级。',
  parameters: { type: 'object', properties: {}, required: [] },
  handler: httpTool({ path: '/api/student/ai-health', method: 'GET', label: 'AI 健康' }),
})

defineTool('Tool_ExportFinetuneData', {
  description: '打包纠错语料为 JSONL 微调数据集（管理员计划任务，Agent 只返回执行命令，不直接跑长任务）。',
  parameters: {
    type: 'object',
    properties: { days: { type: 'integer', default: 7 }, out: { type: 'string' } },
    required: [],
  },
  handler: async (args) => ({
    scheduled: false,
    command: `node scripts/export_corrections_jsonl.mjs --days=${Number(args.days) || 7}${args.out ? ` --out=${args.out}` : ''}`,
    note: '请在服务器计划任务中执行；Agent 不直接触发长耗时导出。',
  }),
})

// ───────────────── 无损解析核心工具 + 异步任务下发 ─────────────────

defineTool('Tool_ParseDocumentLossless', {
  description: '全平台唯一文档无损解析入口：OOXML 直读 + MathType MTEF→LaTeX + 例题/小问/配图版面对齐，输出严格 Tiptap Block JSON。公式提取失败显式留白提示，绝不静默丢弃。任何老师上传或 Agent 后台读取的 DOCX 都必须走这条管线。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      docx_path: { type: 'string', description: '服务端 DOCX 绝对路径（须位于 AGENT_TASK_INPUT_ROOTS 白名单内）' },
      include_images: { type: 'boolean', default: true },
      save_assets: { type: 'boolean', default: true },
    }),
    required: ['docx_path'],
  },
  handler: async (args, ctx) => {
    const p = path.resolve(String(args.docx_path))
    const roots = String(process.env.AGENT_TASK_INPUT_ROOTS || '/var/teacher-api/storage/agent-tasks/input:/var/teacher-api/_samples')
      .split(path.delimiter).filter(Boolean).map((x) => path.resolve(x))
    if (process.env.AGENT_TASK_ALLOW_ANY_PATH !== '1' && !roots.some((r) => p === r || p.startsWith(r + path.sep))) {
      throw new ToolError('PATH_NOT_ALLOWED', `DOCX 路径不在白名单内：${p}`)
    }
    const mod = await import('../teacher/textbook/losslessDocxParser.js')
    const assetDir = args.save_assets === false
      ? ''
      : path.join(ctx.artifactDir || '/var/teacher-api/artifacts/agent', `assets_${artifactOwnerSlug(ctx.userId)}_${Date.now()}`)
    const r = mod.parseLossless(await fs.readFile(p), { fileName: path.basename(p), saveAssetsDir: assetDir })
    const artifact = await writeArtifact(ctx, 'lossless_tiptap', Buffer.from(r.tiptapJson, 'utf8'), 'json')
    return {
      tiptap: r.tiptap,
      stats: r.stats,
      assetCount: Object.keys(r.assets || {}).length,
      assetDir,
      artifact,
      note: '输出为 Tiptap doc：heading / paragraph / inlineMath / image / exampleContainer，前端可直接渲染',
    }
  },
})

defineTool('Tool_SubmitAgentTask', {
  description: '把长耗时任务（文档无损解析、GGB 动态图、学情报告、完整主脑链）下发给后台部门并发执行。前台只拿 taskId，绝不阻塞；用 /api/agent/tasks/:taskId 轮询状态。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      task_type: { type: 'string', enum: ['parse_document_lossless', 'draw_geometry_ggb', 'generate_study_report', 'agent_run'] },
      params: { type: 'object', description: '任务业务参数，身份字段会被后端剥离' },
    }),
    required: ['task_type'],
  },
  handler: async (args, ctx) => {
    const mod = await import('./agentTaskStore.js')
    const task = await mod.createTask({
      ownerId: ctx.userId, taskType: args.task_type, params: args.params || {}, traceId: ctx.traceId || null,
    })
    return { taskId: task.taskId, status: task.status, message: '任务已下发给对应部门', pollUrl: `/api/agent/tasks/${task.taskId}` }
  },
})

// ───────────────── 用户示例中的两个常用别名 ─────────────────

defineTool('Tool_GetStudentWeakness', {
  description: '查询指定学生的薄弱知识点与错题分布（Tool_GetStudentDetail 的学情速查别名）。必须是我名下且已绑定的学生。',
  parameters: {
    type: 'object',
    properties: scopeProps({ student_name: { type: 'string' }, student_user_id: { type: 'string' }, profile_id: { type: 'string' }, limit: { type: 'integer', default: 5 } }),
    required: [],
  },
  handler: async (args, ctx) => {
    const detail = await resolveStudentDetail(args, ctx)
    const limit = Math.min(20, Math.max(1, Number(args.limit) || 5))
    const weak = detail.weak_topics.slice(0, limit)
    return {
      student: detail.student,
      weak_topics: weak.map((w) => w.knowledge_point),
      weak_details: weak,
      mistake_count: detail.mistakes?.length || 0,
      summary: detail.summary,
    }
  },
})

defineTool('Tool_GeneratePaper', {
  description: 'Tool_GenerateLayout 的组卷别名：把检索到的题目排成试卷并导出 PDF。',
  parameters: {
    type: 'object',
    properties: scopeProps({
      question_ids: { type: 'array', items: { type: 'string' } }, from_search: { type: 'boolean' },
      content: { type: 'string' }, title: { type: 'string' }, template_type: { type: 'string', enum: ['handout', 'exam'], default: 'exam' },
    }),
    required: ['subject', 'grade_level'],
  },
  handler: async (args, ctx) => {
    args.template_type = args.template_type || 'exam'
    return registry.get('Tool_GenerateLayout').handler(args, ctx)
  },
})

// ───────────────────────── 公共辅助函数 ─────────────────────────

async function resolveStudentDetail(args, ctx) {
  const store = await import('../teacher/studyPlanStore.js')
  const analytics = await import('../teacher/studentAnalyticsStore.js')
  let profile = null
  if (args.profile_id) profile = await store.getProfile(ctx.userId || '', String(args.profile_id))
  else if (args.student_user_id) profile = (await store.listProfiles(ctx.userId || '', { limit: 100 })).find((p) => p.student_user_id === String(args.student_user_id))
  else {
    const name = String(args.student_name || '').trim()
    if (name) {
      const list = await store.listProfiles(ctx.userId || '', { limit: 100 })
      profile = list.find((p) => String(p.name || '') === name)
        || list.find((p) => String(p.name || '').includes(name))
        || list.find((p) => name.includes(String(p.name || '')))
    }
  }
  if (!profile) throw new ToolError('STUDENT_NOT_FOUND', '未找到你名下可访问的学生档案，请先确认绑定关系')
  const detail = await analytics.getStudentDetail(ctx.userId || '', profile.student_user_id)
  if (!detail) throw new ToolError('NO_BINDING', '该学生未与你建立有效绑定，拒绝访问其学情')
  const weak_topics = (detail.knowledge || [])
    .filter((k) => Number(k.mastery) < 70)
    .map((k) => ({ knowledge_point: k.kp, mastery: k.mastery, lost: k.lost, count: k.count }))
  return { student: detail.student, weak_topics, mistakes: detail.mistakes || [], summary: detail.summary || {} }
}

async function composeContent(args, ctx) {
  if (args.content && String(args.content).trim()) return String(args.content)
  let items = []
  if (Array.isArray(args.question_ids) && args.question_ids.length) {
    const m = await import('../teacher/questionBankStore.js')
    items = await Promise.all(args.question_ids.slice(0, 30).map((id) => m.getQuestion(ctx.userId || '', String(id))))
    items = items.filter(Boolean)
  } else if (args.from_search) {
    items = ctx.stepResults?.lastSearchQuestions?.items || []
  }
  if (!items.length) throw new ToolError('EMPTY_CONTENT', '讲义正文为空：请提供 content，或先检索题目再传 question_ids / from_search=true')
  const parts = items.map((q, i) => {
    const ans = q.answer ? `<blockquote><b>答案：</b>${esc(q.answer)}</blockquote>` : ''
    const analysis = args.show_analysis_label !== false && q.analysis ? `<blockquote><b>解析：</b>${esc(q.analysis)}</blockquote>` : ''
    return `<h3>${i + 1}. ${String(q.content || '').slice(0, 4000)}</h3>${ans}${analysis}`
  })
  return `<h2>${esc(args.title || `${args.subject || ''}专题讲义`)}</h2>` + parts.join('<hr/>')
}

// ───────────────────────── 对外 API ─────────────────────────

export function registerTool(name, def) { defineTool(name, def); return registry.get(name) }
export function getTool(name) { return registry.get(name) || null }
export function listToolNames() { return [...registry.keys()] }
export function listTools() {
  return [...registry.values()].map(({ name, description, parameters, required_role }) => ({ name, description, parameters, required_role }))
}
/** DeepSeek / OpenAI Function Calling 格式 */
export function getToolSchemas(names) {
  const wanted = Array.isArray(names) && names.length ? names : [...registry.keys()]
  return wanted.map((n) => {
    const t = registry.get(n)
    if (!t) return null
    return { type: 'function', function: { name: t.name, description: t.description.slice(0, 500), parameters: t.parameters } }
  }).filter(Boolean)
}
/** 给模型看的结果摘要：大数组截断，避免污染下一轮上下文 */
export function compactForModel(name, result) {
  const s = JSON.stringify(result ?? {})
  if (s.length <= 2400) return s
  const brief = { tool: name, note: '结果较长已截断，完整数据保留在执行日志中' }
  if (Array.isArray(result?.items)) {
    brief.total = result.total
    brief.items = result.items.slice(0, 3).map((x) => ({ id: x.id, content: String(x.content || '').slice(0, 160), knowledge_point: x.knowledge_point }))
  }
  if (Array.isArray(result?.weak_topics)) brief.weak_topics = result.weak_topics.slice(0, 10)
  if (result?.artifact) brief.artifact = result.artifact
  if (result?.plan) brief.plan = { id: result.plan.id, title: result.plan.title }
  return JSON.stringify(brief)
}
export async function invokeTool(name, rawArgs, ctx = {}) {
  const tool = registry.get(name)
  if (!tool) throw new ToolError('UNKNOWN_TOOL', `未知工具：${name}`)
  const args = cleanArgs(rawArgs)
  for (const key of tool.parameters.required || []) {
    if (args[key] === undefined || args[key] === null || args[key] === '') {
      throw new ToolError('MISSING_ARG', `${name} 缺少必填参数：${key}`)
    }
  }
  const started = Date.now()
  try {
    const data = await tool.handler(args, ctx)
    return { success: true, data, error: null, trace_id: ctx.traceId || null, duration_ms: Date.now() - started }
  } catch (e) {
    const code = e?.code || 'TOOL_FAILED'
    return { success: false, data: null, error: { code, message: e?.message || '工具执行失败' }, trace_id: ctx.traceId || null, duration_ms: Date.now() - started }
  }
}

export default { registerTool, getTool, listTools, listToolNames, getToolSchemas, invokeTool, compactForModel, ToolError, artifactOwnerSlug }
