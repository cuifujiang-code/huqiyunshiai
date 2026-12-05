/**
 * structuredPaper.js —— 试卷工具箱「换芯」引擎
 *
 * 图片 → 豆包视觉 OCR → 结构化 Markdown（文本 + LaTeX + 图片坐标占位符）
 *      → 从原图精确裁切几何图形 → 与题号绑定 → 交付干净原卷
 *
 * 设计原则：
 * 1. 绝不再把整页原图拼成 PDF/Word 冒充「还原试卷」。
 * 2. OCR 失败时留白提示，绝不输出裸 LaTeX / JSON / HTML 源码。
 * 3. 坐标统一为 0~1000 相对坐标，避免不同分辨率图片错位。
 * 4. 红笔批改按像素洗白；黑色手写作保守增强，不冒险抹掉印刷体。
 */
import { callDoubaoAI, callDoubaoVisionAI, isDoubaoConfigured } from '../doubaoClient.js'
import { redrawGeometry } from './geometryRedraw.js'
import { runGgbRepro } from './ggbReproPipeline.js'
import { specRedraw } from './figureSpecRedraw.js'
import { replaceDslBlocks, renderDsl, GEOMETRY_DSL_SYSTEM_PROMPT_JS, extractDslJson } from './dslRenderer.js'
import { normalizeExamMarkdown } from './markdownCleaner.js'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PY_FIGURE_CLEAN = path.join(__dirname, 'figure_clean.py')

/**
 * 专家级矢量重绘：走 GGB 复现管线（主智能体的绘图能力）。
 *
 * 与旧的 redrawGeometry 的本质区别：
 *   redrawGeometry —— 让视觉模型直接吐 2D 坐标，画出来是"看起来像"的示意图（正方体会被画成棱柱）；
 *   runGgbRepro  —— 视觉模型只解析**几何结构**（顶点/棱/面/垂直平行关系，禁止给坐标），
 *                   由下游构造器按约束**算出三维坐标**，再用 GGB 真 3D 渲染，
 *                   最后拿渲染图和原图做 SSIM/线距比对，迭代到达标为止。
 * 这才是「坐标由约束算出来」而不是「模型猜出来」。
 */
async function expertRedraw({ stem, caption, imageBase64, maxIter = 3, onProgress }) {
  const r = await runGgbRepro({
    imageBase64,
    text: [stem, caption ? `图形说明：${caption}` : ''].filter(Boolean).join('\n'),
    maxIter,
    onProgress: (stage, detail) => {
      try { onProgress?.(stage, detail) } catch { /* noop */ }
    },
  })
  if (!r?.ok || !r.preview) {
    const why = r?.error || r?.note || '专家重绘未达标'
    throw new Error(String(why).slice(0, 160))
  }
  let width = 900
  let height = 760
  try {
    const sharpMod = (await import('sharp')).default
    const meta = await sharpMod(Buffer.from(r.preview.split(',')[1], 'base64')).metadata()
    width = meta.width || width
    height = meta.height || height
  } catch { /* 尺寸读不到时用默认值，不影响出图 */ }
  return {
    dataUrl: r.preview,
    width,
    height,
    spec: r.schema || null,
    score: r.best?.score,
    ssim: r.best?.ssim,
    chamfer: r.best?.chamfer,
    iterations: r.iterations,
    note: r.note || '',
  }
}

/**
 * 多帧融合：老师对同一页连拍多张时，自动归组并择优/中值融合。
 * 只有 ≥2 张才值得跑；失败时原样返回，绝不让融合拖累出卷。
 */
function fuseMultiFrame(images, timeoutMs = 90000) {
  return new Promise((resolve) => {
    if (!Array.isArray(images) || images.length < 2) return resolve(images)
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    try {
      const child = execFile(
        'python3', [path.join(__dirname, 'multiframe_fuse.py')],
        { timeout: timeoutMs, maxBuffer: 80 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            console.warn('[structuredPaper] 多帧融合失败，按原图处理', String(err.message).slice(0, 140), String(stderr).slice(0, 160))
            return finish(images)
          }
          try {
            const out = JSON.parse(String(stdout))
            if (!out?.ok || !Array.isArray(out.pages) || !out.pages.length) return finish(images)
            console.log('[structuredPaper] 多帧融合完成', {
              输入: out.total, 页数: out.pageCount,
              分组: out.groups, 方法: out.pages.map((p) => p.method),
            })
            finish(out.pages.map((p) => ({
              base64: p.base64,
              name: p.name,
              mimeType: 'image/jpeg',
              fused: { frames: p.frames, method: p.method, sharpness: p.sharpness },
            })))
          } catch (e) {
            console.warn('[structuredPaper] 多帧融合输出解析失败', String(stdout).slice(0, 120))
            finish(images)
          }
        },
      )
      child.on('error', (e) => {
        console.warn('[structuredPaper] 多帧融合进程异常', String(e?.message || e).slice(0, 120))
        finish(images)
      })
      if (child.stdin) child.stdin.on('error', () => { /* 由回调统一收口 */ })
      try {
        child.stdin.end(JSON.stringify({ images: images.map((i) => ({ base64: i.base64, name: i.name })) }))
      } catch (e) {
        console.warn('[structuredPaper] 多帧融合 stdin 写入失败', String(e?.message || e).slice(0, 120))
        finish(images)
      }
    } catch (e) {
      console.warn('[structuredPaper] 无法启动多帧融合进程', e?.message)
      finish(images)
    }
  })
}

/**
 * 调用 Python 配图清洗引擎（去手写 + 光照归一化 + 印刷级提纯）。
 * 失败时返回 null，由调用方退回到 JS 内的保守清洗 —— 绝不让清洗失败阻断出卷。
 */
function cleanFigureByPython(base64, { mode = 'standard', scale = 900, timeoutMs = 25000 } = {}) {
  return new Promise((resolve) => {
    let done = false
    const finish = (v) => { if (!done) { done = true; resolve(v) } }
    try {
      const child = execFile(
        'python3', [PY_FIGURE_CLEAN],
        { timeout: timeoutMs, maxBuffer: 40 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            console.warn('[structuredPaper] 配图清洗失败', String(err.message).slice(0, 160), String(stderr).slice(0, 200))
            return finish(null)
          }
          try {
            const out = JSON.parse(String(stdout))
            if (!out?.ok) {
              console.warn('[structuredPaper] 配图清洗返回异常', out?.error)
              return finish(null)
            }
            finish(out)
          } catch (e) {
            console.warn('[structuredPaper] 配图清洗输出无法解析', String(stdout).slice(0, 160))
            finish(null)
          }
        },
      )
      // ★ 子进程可能因缺依赖（如 cv2）提前退出，stdin 写入会抛 EOF/EPIPE。
      //   必须监听，否则未捕获的 'error' 事件会直接打崩整个 Node 进程。
      child.on('error', (e) => {
        console.warn('[structuredPaper] 配图清洗进程异常', String(e?.message || e).slice(0, 120))
        finish(null)
      })
      if (child.stdin) child.stdin.on('error', () => { /* 由回调/exit 统一收口 */ })
      try {
        child.stdin.end(JSON.stringify({ image: base64, mode, scale }))
      } catch (e) {
        console.warn('[structuredPaper] 配图清洗 stdin 写入失败', String(e?.message || e).slice(0, 120))
        finish(null)
      }
    } catch (e) {
      console.warn('[structuredPaper] 无法启动配图清洗进程', e?.message)
      finish(null)
    }
  })
}

const VISION_SYSTEM = `你是 K12 试卷结构化引擎，把照片里的试卷还原成「可直接排版印刷的干净原卷 Markdown」。

【输出格式】只输出 Markdown 正文，不要解释、不要 JSON、不要代码块围栏、不要 HTML。
- 第一行必须写：# 试卷名称：<照片页眉里印刷的完整试卷标题>
- 大题标题用：## 一、单选题（本题共 8 小题，每小题 5 分，共 40 分）
- 题目用：1. 题干文字……；选项独立一行：A. ……  B. ……
- 所有数学公式、分式、根式、矩阵、函数都用 LaTeX：行内 $...$，独立公式 $$...$$。
  例：已知函数 $f(x)=\\frac{x^2+9}{x^2+4}$，求 $f(x)$ 的最小值。
- 【配图判定由你负责，这是你的核心判断】先问自己：**这道题离开图还能不能做？**
  只有当题干的关系必须靠图才能确定时，才算「需要图」。反例（不需要图）：已知正方体棱长、求某个几何体可能是——
  所有条件已由文字唯一确定，图只是示意，学生自己画的草稿更不能当原题配图。
- 【印刷图 vs 学生手绘图，必须分清】图片里有两类图形：
  · 印刷图 origin=printed —— 由试卷排版印刷，线条规整、粗细均匀、与正文字体同色同精度；
  · 学生手绘图 origin=handwritten —— 铅笔/蓝笔/红笔画的草稿、辅助线、标注圈，笔迹潦草、粗细不匀、常压在题干或空白处。
  **学生手绘图不得直接作为配图**：但若该题必须有图（题干写「如图」或含几何体），
  仍按 origin=handwritten 标出——系统会用矢量重绘替代，绝不把学生的原始笔迹印进试卷。
- 需要保留的印刷图形，紧跟该题目插入一行占位符（五段，用 | 分隔）：
  [[FIG:f1|123,456,789,900|图形简述|essential|printed]]
  第 4 段 necessity：essential（解题必需）或 decorative（文字可完全替代）；
  第 5 段 origin：printed（印刷图）或 handwritten（学生手绘）。
  只有 necessity=essential 且 origin=printed 才会被采用，其余一律丢弃。
  前三个数字是图形在原图中的**紧贴边界框**，0~1000 相对坐标（左上角 0,0，右下角 1000,1000）；
  必须完整框住图形本身及其全部顶点字母标签，但不要框住整页或大段题干文字。
- 【图形定位失败才降级】只有当题目确实需要印刷图、但该图在原照片中被手写大面积覆盖到无法给出可信边界框时，
  才改用紧跟题目输出一行 [[DSL: {...}]]，并且必须在题干里把图形的拓扑（顶点、连线、垂直/平行关系）描述清楚。绝不生图。
  {"version":"1.0","type":"plane","constructs":[{"id":"g","kind":"regular_polygon","sides":6,"center":[0,0],"radius":2,"rotation_deg":0,"labels":["A","B","C"]}],"segments":[{"from":"A","to":"B","style":"solid"}]}
  空间建系题用 type="3d_coord" + origin/axes/points；辅助线写进 segments（solid/dashed/unknown）。
  正多边形只写 sides/radius/center/rotation_deg，禁止逐点编造顶点坐标——顶点由后端代码精算。
- 题干内禁止出现手写答案、红色批改、勾选痕迹、分数、草稿；一律忽略。
- 看不清的印刷字写 (?)；某题完全看不清则整题写：（此题识别失败，请核对原图），不要编造。
- 分页标记不要输出；同一份试卷第二页从第一页最后的题号继续。
- 【跨页零容忍】严禁输出「承接上页 / 题干承接上页 / 上接第 X 页 / 剩余选项如下 / 此处省略 / 见上页 / 续上页」等任何过渡性、说明性、概括性文字；跨页题只保留完整题干与选项本身。`

const FIG_RE = /\[\[FIG:([A-Za-z0-9_-]+)\|([^\]|]+)\|([^\]|]*)(?:\|([A-Za-z]*))?(?:\|([A-Za-z]*))?\]\]/g
const MAX_TEXT_CHARS = 120000

/**
 * ★ 配图必要性判定（2026-12-03 重构）
 * 旧逻辑只认「如图/下图」字面，把「在棱长为3的正方体 ABCD-A₁B₁C₁D₁ 中」这类
 * 不写"如图"但必须有图的立体几何题全部误杀（实测第10题正方体图被 skipped）。
 * 现在以视觉模型给的 necessity 标记为首选，缺失时才用几何实体词兜底。
 */
const FIGURE_HINT_RE = /(?:如图|下图|上图|右图|左图|图中|见下图|见上图|见右图|见左图|附图|图形所示|图中所示|如下图形)/
const GEOM_ENTITY_RE = /(?:正方体|长方体|平行六面体|三棱锥|四棱锥|五棱锥|棱锥|三棱柱|四棱柱|棱柱|棱台|圆台|圆柱|圆锥|四面体|旋转体|球体|截面|三视图|直观图|展开图|平行四边形|菱形|梯形|矩形|正方形|直角三角形|等边三角形|三角形|四边形|多边形|椭圆|双曲线|抛物线|圆|坐标系|图象|图像|频率分布直方图|茎叶图|散点图|折线图|扇形图|条形图|等高堆积|示意图|平面区域|可行域|网格|单位圆|数轴)/
/** 顶点命名链：ABCD / A₁B₁C₁D₁ / P-ABCD 之类，出现即高度可能依赖图形 */
const VERTEX_CHAIN_RE = /[A-Z][₀-₉]?\s*[-－]?\s*[A-Z][₀-₉]?(?:\s*[-－]?\s*[A-Z][₀-₉]?){1,}/

export function hasFigureHint(text) {
  return FIGURE_HINT_RE.test(String(text || ''))
}

/**
 * 该配图是否应保留。（2026-12-03 二次收紧）
 *
 * 教训：上一版用「正方体/椭圆等几何实体词」做兜底放行，结果把学生自己画的
 * 解题草稿当成了原题配图印进新卷（浙江9+1联盟卷第10题）。用户判定为事故。
 * 现在原则是：**宁可不出图，也绝不把学生手稿印进试卷**。
 *
 * @param {string} stem 本题题干
 * @param {{necessity?:string,origin?:string,caption?:string,bbox?:number[]|null}} fig
 */
export function needsFigure(stem, fig = {}) {
  const s = String(stem || '')
  const necessity = String(fig.necessity || '').toLowerCase()
  const origin = String(fig.origin || '').toLowerCase()

  // 1) 学生手绘图：不得直接印，但「解题必需」的图转重绘而不是丢弃
  //    ★ 2026-12-04：原逻辑一票否决，会把「印刷图被学生涂鸦覆盖」误判成手绘后直接消失；
  //    现在只要题干明确需要图（如图/essential），就保留为候选，由脏图门禁强制主控重绘。
  if (origin === 'handwritten') return necessity === 'essential' || hasFigureHint(s)
  // 2) 模型判定为装饰性：丢弃
  if (necessity === 'decorative') return false
  // 3) 模型判定解题必需且为印刷图（或未标 origin，但已判必需）：保留
  if (necessity === 'essential') return true
  // 4) 题干明确指向图形（「如图/下图/图中」）：保留
  if (hasFigureHint(s)) return true
  // 5) 其余一律不配图 —— 条件已由文字唯一确定的题，配图只会引入错误
  return false
}

/** 保守清洗：去掉模型偶发的代码围栏/HTML/页码标记与分页说明 */
function cleanVisionOutput(raw) {
  return String(raw || '')
    .replace(/```[a-zA-Z]*\s*/g, '')
    .replace(/^\s*---\s*第?\s*\d+\s*页[^-\n]*---\s*$/gm, '')
    .replace(/^\s*第\s*\d+\s*页\s*[，,]?\s*共\s*\d+\s*页\s*$/gm, '')
    .replace(/<\/?(?:div|span|p|br|img|section|html|body)[^>]*>/gi, '')
    .replace(/\[图片\]|\[图像\]|（图）/g, (m, offset, s) => (s.slice(Math.max(0, offset - 12), offset).includes('[[') ? '' : m))
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
}

/**
 * ★ 过渡性废话清洗（代码兜底，不指望模型自觉）：
 * 模型即使理解了跨页规则，也常把「题干承接上页」当正文输出。这里在落库前删除，
 * 避免 PDF / Word 里出现没有被 Prompt 约束住的残留。
 */

/**
 * 跨页缝合：逐页 OCR 后，页首常残留上一题的续行（典型如第9题的 C/D 落在下一页顶部）。
 * 之前直接 join，导致这些行被当成"下一题之前的多余文本"丢掉或被吞进新题。
 * 这里按"页首孤儿行 → 追加到上一页末尾"的确定性规则缝合，并剔除页眉页脚。
 */
export function stitchPageParts(parts = []) {
  if (!Array.isArray(parts) || parts.length <= 1) return (parts || []).join('\n\n')
  const FOOTER = /^(?:第\s*\d+\s*页\s*[，,、]?\s*共\s*\d+\s*页|第\s*\d+\s*页|\d{4}\s*届.*(?:试题卷|联考|月考)|姓名[：:].*|班级[：:].*|考号[：:].*|座号[：:].*)$/
  const isQuestion = (l) => /^\s*(\d{1,2})\s*[.．、]/.test(l)
  const isOption = (l) => /^\s*[A-H]\s*[.．、]/.test(l)
  let out = String(parts[0] || '').replace(/\s+$/, '')
  for (let i = 1; i < parts.length; i++) {
    const lines = String(parts[i] || '').split(/\r?\n/)
    const lead = []
    let k = 0
    while (k < lines.length && !isQuestion(lines[k])) {
      const t = lines[k].trim()
      if (t && !FOOTER.test(t)) lead.push(lines[k])
      k++
    }
    const rest = lines.slice(k).join('\n').trim()
    // 页首孤儿行（选项续行 / 段落续行）一律接回上一页末尾
    if (lead.length) out += '\n' + lead.join('\n').replace(/^\n+/, '')
    if (rest) out += '\n\n' + rest
  }
  return out.replace(/\n{4,}/g, '\n\n\n')
}

/** 选择题选项完整性体检：A/B 有而 C/D 缺的题，必须显式告警，绝不静默 */
export function auditChoiceOptions(markdown) {
  const lines = String(markdown || '').split(/\r?\n/)
  const problems = []
  let cur = null
  const opts = { A: false, B: false, C: false, D: false }
  const flush = () => {
    if (!cur) return
    const need = opts.A || opts.B || opts.C || opts.D
    if (need && !(opts.A && opts.B && opts.C && opts.D)) {
      const miss = ['A', 'B', 'C', 'D'].filter((x) => !opts[x])
      problems.push(`第${cur}题缺少选项 ${miss.join('/')}（跨页或识别截断，请核对原卷）`)
    }
  }
  for (const l of lines) {
    const q = l.match(/^\s*(\d{1,2})\s*[.．、]/)
    if (q) { flush(); cur = q[1]; opts.A = opts.B = opts.C = opts.D = false; continue }
    const o = l.match(/^\s*([A-H])\s*[.．、]/)
    if (o && cur && opts[o[1]] !== undefined) opts[o[1]] = true
  }
  flush()
  return problems
}

export function stripCrossPageFiller(text) {
  return String(text || '')
    .split(/\r?\n/)
    .filter((line) => !(
      /^\s*[（(]?\s*(?:题干)?(?:承接|上接|接|续)(?:上|前|第\s*\d+\s*)页|[（(]\s*承接上页\s*[)）]|剩余选项如下|选项如下|见上页|续上页/i.test(line)
      && !/^\s*\d+\s*[.．、]/.test(line)
    ))
    // ★ 原卷页脚（「高三数学试题 第 2 页（共 4 页）」）会被 OCR 当正文吐出来，
    //   成品卷自己有页脚，这里必须清掉，否则一页上会出现两个页码。
    .filter((line) => !/^\s*.{0,16}第\s*\d+\s*页\s*[（(]\s*共\s*\d+\s*页\s*[）)]\s*$/.test(line))
    .filter((line) => !/^\s*第\s*\d+\s*页\s*[，,]?\s*共\s*\d+\s*页\s*$/.test(line))
    .join('\n')
    .replace(/(?:题干)?(?:承接|上接|接|续)(?:上|前|第\s*\d+\s*)页[，,：:]?\s*/g, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
}

/** 从 OCR 文本中提取试卷名称（优先模型输出的第一行，其次页眉常见模式） */
function detectTitle(text, fallback = '') {
  const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  for (const line of lines.slice(0, 8)) {
    const m = line.match(/^#\s*(?:试卷名称|标题)?[:：]?\s*(.+)$/)
    if (m) {
      const t = m[1].replace(/[*`#]/g, '').trim()
      if (t.length >= 4 && t.length <= 80) return t
    }
  }
  for (const line of lines.slice(0, 12)) {
    const t = line.replace(/^#+\s*/, '').replace(/[*`]/g, '').trim()
    if (/试卷|试题|限时练|联考|月考|期中|期末|模拟/.test(t) && t.length >= 6 && t.length <= 80) return t
  }
  return String(fallback || '').trim() || '试卷'
}

/** 解析占位符 → 纯净 Markdown + 图片元数据 */
function extractFigures(markdown) {
  const figures = []
  const seen = new Set()
  const normalized = String(markdown || '').replace(
    FIG_RE,
    (_all, id, bboxRaw, caption, necessityRaw, originRaw) => {
      const nums = String(bboxRaw).split(/[,，\s]+/).map(Number)
      let bbox = nums.length >= 4 && nums.slice(0, 4).every((n) => Number.isFinite(n)) ? nums.slice(0, 4) : null
      if (bbox && bbox.every((n) => n >= 0 && n <= 1000)) {
        // 模型偶尔给出 x1>x2 / y1>y2，自动纠正
        if (bbox[0] > bbox[2]) [bbox[0], bbox[2]] = [bbox[2], bbox[0]]
        if (bbox[1] > bbox[3]) [bbox[1], bbox[3]] = [bbox[3], bbox[1]]
      } else {
        bbox = null
      }
      const key = String(id).toLowerCase()
      const figId = seen.has(key) ? `${id}_${figures.length + 1}` : id
      seen.add(figId)
      const nec = String(necessityRaw || '').toLowerCase()
      const org = String(originRaw || '').toLowerCase()
      figures.push({
        id: figId,
        bbox,
        caption: String(caption || '几何图形').trim().slice(0, 60),
        necessity: nec === 'essential' || nec === 'decorative' ? nec : '',
        origin: org === 'printed' || org === 'handwritten' ? org : '',
        page: 1,
        status: bbox ? 'ok' : 'no-bbox',
      })
      return `[[FIG:${figId}]]`
    },
  )
  // 模型有时输出 ![图](FIG:f1) 之类，统一成我们的占位符
  const final = normalized
    .replace(/!\[[^\]]*\]\((?:FIG:|fig:)?(f\d+)\)/gi, (_m, id) => `[[FIG:${id}]]`)
    .replace(/(?:^|\n)\s*（(?:图|表)）\s*(?=\n|$)/g, '\n')
  return { markdown: final, figures }
}

/** 相对坐标 → sharp.extract 区域；自动补 2% padding 且不越界（B0：原 1.5% 会切掉贴边字母标注） */
function bboxToExtract(bbox, width, height) {
  if (!Array.isArray(bbox) || bbox.length < 4 || !width || !height) return null
  const [x1, y1, x2, y2] = bbox.map((n) => Math.max(0, Math.min(1000, Number(n) || 0)))
  const padX = Math.max(8, Math.round(Math.abs(x2 - x1) * 0.02))
  const padY = Math.max(8, Math.round(Math.abs(y2 - y1) * 0.02))
  const left = Math.max(0, Math.floor(((Math.min(x1, x2) - padX) / 1000) * width))
  const top = Math.max(0, Math.floor(((Math.min(y1, y2) - padY) / 1000) * height))
  const right = Math.min(width, Math.ceil(((Math.max(x1, x2) + padX) / 1000) * width))
  const bottom = Math.min(height, Math.ceil(((Math.max(y1, y2) + padY) / 1000) * height))
  const w = right - left
  const h = bottom - top
  if (w < 12 || h < 12 || w * h > width * height * 0.92) return null
  return { left, top, width: w, height: h }
}

/** 单张图片裁出几何图：原图裁切 + 去手写清洗（仅作为「参考图」与干净图兜底，脏图必须重绘） */
/**
 * 重绘失败兜底：改用原图裁切（cropFigure 已轻清洗）而不是留白；
 * 若连原图裁切也不可用 → 抛错，整卷阻断，绝不交付缺图卷。
 */
function fallbackOriginalCrop(crop, fig, reason) {
  if (crop && crop.dataUrl) {
    return {
      ...crop,
      source: 'original-crop',
      caption: '原图照录（清洗后）',
      fallback: 'original_with_marks',
      redrawError: String(reason || '重绘失败'),
      note: `重绘失败→原图裁切（清洗后，含原图标注，已过脏图门禁）；${String(reason || '').slice(0, 80)}`,
    }
  }
  throw new Error(`整卷阻断：图形 ${fig && fig.id} 重绘失败且原图裁切不可用（${String(reason || '未知原因').slice(0, 80)}）`)
}

async function cropFigure(sharp, rawImage, figure, meta) {
  const region = bboxToExtract(figure.bbox, meta.width, meta.height)
  if (!region) {
    return { ...figure, status: 'no-bbox', dataUrl: '', error: '坐标无效或区域过大，已留白提示' }
  }

  // ★ B0（2026-12-04）：清洗结果自检 —— 模糊栅格图（原 PDF 里的低清配图）在
  //   standard/strong 下会被判成 print-only 层，输出近空白（ink<0.4%、孤立噪点上千）。
  //   识别到退化就回退 light 模式；仍退化则外扩裁切框再试（检测框可能贴太紧）。
  const cleanScore = (st) => (Number(st?.ink_ratio) || 0) - (Number(st?.specks_removed) || 0) / 12000
  const degradedClean = (st) => {
    if (!st) return true
    const ink = Number(st.ink_ratio) || 0
    const specks = Number(st.specks_removed) || 0
    return String(st.inkLayer || '') === 'print-only' || ink < 0.004 || specks > 200
  }
  const cleanBest = async (buf) => {
    const attempts = []
    const std = await cleanFigureByPython(buf.toString('base64'), { mode: 'standard', scale: 900 })
    if (std?.image) attempts.push({ res: std, mode: 'standard' })
    if (!std?.image || degradedClean(std.stats)) {
      const light = await cleanFigureByPython(buf.toString('base64'), { mode: 'light', scale: 900 })
      if (light?.image) attempts.push({ res: light, mode: 'light' })
    }
    if (!attempts.length) return null
    attempts.sort((a, b) => cleanScore(b.res.stats) - cleanScore(a.res.stats))
    return attempts[0]
  }

  try {
    // ① 按原分辨率精确裁切（不做任何缩放，保证几何比例零失真）
    const cropBuf = await sharp(rawImage, { failOn: 'none' })
      .rotate()
      .extract(region)
      .png({ compressionLevel: 6 })
      .toBuffer()

    // ② 交给 Python 清洗引擎（standard 失败自动回退 light；仍失败则外扩裁切框重试）
    let best = await cleanBest(cropBuf)
    let usedRegion = region
    let regionExpanded = false
    if (!best || degradedClean(best.res.stats)) {
      const bboxOk = Array.isArray(figure.bbox) && figure.bbox.length >= 4
      if (bboxOk) {
        const [bx1, by1, bx2, by2] = figure.bbox.map((n) => Number(n) || 0)
        const mx = Math.max(4, Math.abs(bx2 - bx1) * 0.06)
        const my = Math.max(4, Math.abs(by2 - by1) * 0.06)
        const exp = bboxToExtract([
          Math.min(bx1, bx2) - mx, Math.min(by1, by2) - my,
          Math.max(bx1, bx2) + mx, Math.max(by1, by2) + my,
        ], meta.width, meta.height)
        if (exp) {
          const buf2 = await sharp(rawImage, { failOn: 'none' }).rotate().extract(exp).png({ compressionLevel: 6 }).toBuffer()
          const best2 = await cleanBest(buf2)
          if (best2 && (!best || cleanScore(best2.res.stats) > cleanScore(best.res.stats))) {
            best = best2
            usedRegion = exp
            regionExpanded = true
          }
        }
      }
    }
    if (best?.res?.image && best.res.width && best.res.height) {
      const py = best.res
      return {
        ...figure,
        status: 'ok',
        srcWidth: usedRegion.width,
        srcHeight: usedRegion.height,
        width: py.width,
        height: py.height,
        dataUrl: py.image,
        cleanStats: py.stats ? {
          coloredPenRatio: py.stats.colored_pen_ratio,
          inkRatio: py.stats.ink_ratio,
          specksRemoved: py.stats.specks_removed,
          scale: py.stats.scale,
          inkLayer: py.stats.inkLayer || null,
          cleanMode: best.mode,
          regionExpanded,
        } : undefined,
      }
    }

    // ③ 兜底：Python 不可用时走 JS 保守清洗（只洗红笔，绝不抹印刷体）
    const { data, info } = await sharp(cropBuf, { failOn: 'none' }).ensureAlpha().raw()
      .toBuffer({ resolveWithObject: true })
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2]
      // 红笔 / 红圈：洗白
      if (r > 118 && r - g > 26 && r - b > 26 && r > g * 1.16 && r > b * 1.16) {
        data[i] = 255; data[i + 1] = 255; data[i + 2] = 255
      }
    }
    const scale = Math.min(3, Math.max(1, 900 / Math.max(info.width, 1)))
    const buf = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .resize({ width: Math.round(info.width * scale), kernel: 'lanczos3' })
      .linear(1.12, -10)
      .flatten({ background: '#ffffff' })
      .png({ compressionLevel: 7 })
      .toBuffer()
    return {
      ...figure,
      status: 'ok',
      srcWidth: region.width,
      srcHeight: region.height,
      width: info.width * scale,
      height: info.height * scale,
      dataUrl: `data:image/png;base64,${buf.toString('base64')}`,
    }
  } catch (e) {
    return { ...figure, status: 'crop-error', dataUrl: '', error: e?.message || '裁切失败' }
  }
}

/** 取图形占位符前面那道题的完整题干（含题号行），作为「如图」判定与语义重绘的主输入 */
function stemForFigure(markdown, figId) {
  const lines = String(markdown || '').split(/\r?\n/)
  const idx = lines.findIndex((l) => l.includes(`[[FIG:${figId}]]`))
  if (idx < 0) return ''
  const buf = []
  for (let i = idx - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line) continue
    const isQuestionLine = /^\d+\s*[.．、]/.test(line)
    buf.unshift(line)
    // 走到本题题号行即停：题号行本身必须纳入题干（「如图」常就写在这里）
    if (isQuestionLine) break
  }
  // ★ 选项里的解析式是函数图确定性重绘的唯一权威来源，必须一并传给重绘引擎。
  //   例如「则 f(x) 的解析式可能为」的四个选项里含 f(x)=\frac{4\sin x}{x^2+2}。
  for (let i = idx + 1, taken = 0; i < lines.length && taken < 8; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (/^\d+\s*[.．、]/.test(line) || /^##?\s/.test(line)) break
    buf.push(line)
    taken++
    if (buf.join(' ').length > 1400) break
  }
  return buf.join(' ').slice(-1400)
}

/**
 * 结构化解析主入口
 * @param {Array<{base64:string,name?:string,mimeType?:string}>} images
 * @param {{onProgress?:Function, fallbackTitle?:string}} options
 * @returns {Promise<{title:string, markdown:string, figures:Array, warnings:string[], pages:number, stats:object}>}
 */
/** 按题号切题块（返回 {no, text, index}，按出现顺序） */
function splitQuestionBlocks(markdown) {
  const text = String(markdown || '')
  const re = /^\s*(\d{1,2})\s*[.．、]/gm
  const starts = []
  let m
  while ((m = re.exec(text))) starts.push({ no: Number(m[1]), index: m.index })
  if (!starts.length) return { prefix: text, blocks: [] }
  const prefix = text.slice(0, starts[0].index)
  const blocks = starts.map((s, i) => ({
    no: s.no,
    text: text.slice(s.index, i + 1 < starts.length ? starts[i + 1].index : text.length).trim(),
    index: s.index,
  }))
  return { prefix, blocks }
}

/** 题序重排：按题号数值升序（1..19），禁止按上传顺序/文件名顺序 */
export function sortQuestionBlocks(markdown) {
  const { prefix, blocks } = splitQuestionBlocks(markdown)
  if (blocks.length <= 1) return String(markdown || '')
  blocks.sort((a, b) => (a.no - b.no) || (a.index - b.index))
  return `${prefix}${blocks.map((b) => b.text).join('\n\n')}`
}

/**
 * 完整性校验：选项数（选择题 ≥4 / A-D 齐全）、小问号连续、图占位有图。
 * 返回 { ok, pending:[{no,missing[],detail}], warnings[], checked }
 */
export function auditPaperCompleteness(markdown, figures = []) {
  const { blocks } = splitQuestionBlocks(markdown)
  const figMap = new Map((figures || []).filter((f) => f && f.id).map((f) => [String(f.id).toLowerCase(), f]))
  const pending = []
  const warnings = []
  for (const b of blocks) {
    const t = b.text
    const missing = []
    // 选项：只有出现 A-H 选项才按选择题校验；要求 A-D 全部存在
    const letters = [...new Set([...t.matchAll(/(?:^|[\s\n（(，,；;])([A-H])\s*[.．、]/g)].map((m) => m[1]))]
    if (letters.length > 0) {
      const need = ['A', 'B', 'C', 'D']
      for (const L of need) if (!letters.includes(L)) missing.push(`选项 ${L}`)
    }
    // 小问：若出现（1）（2）式编号，要求从 1 连续
    const subs = [...new Set([...t.matchAll(/[（(]\s*(\d{1,2})\s*[）)]/g)].map((m) => Number(m[1])))].sort((a, b) => a - b)
    if (subs.length && subs[0] === 1) {
      for (let i = 1; i <= subs[subs.length - 1]; i++) if (!subs.includes(i)) missing.push(`小问（${i}）`)
    }
    // 图：占位符必须有真实 dataUrl；"如图"但无占位只告警（不阻塞，避免 OCR 漏检测直接卡死出卷）
    const phs = [...new Set([...t.matchAll(/\[\[FIG:([\w-]+)\]\]/g)].map((m) => m[1]))]
    for (const id of phs) {
      const fig = figMap.get(String(id).toLowerCase())
      // 学生手绘图：按规则不转，属“有意留白”，不算缺项
      if (fig && (fig.source === 'figure-missing-handwritten' || fig.source === 'figure-missing-dirty' || fig.skipReason)) continue
      if (!fig || !fig.dataUrl) missing.push(`图 ${id} 缺失`)
    }
    if (!phs.length && /(如图|下图|图中|图所示)/.test(t)) {
      warnings.push(`第 ${b.no} 题题干引用图但未定位到图形占位，已提示核对（不静默重画）`)
    }
    if (missing.length) pending.push({ no: b.no, missing, detail: `第 ${b.no} 题缺：${missing.join('、')}` })
  }
  // 题号重复
  const seen = new Set()
  for (const b of blocks) {
    if (seen.has(b.no)) pending.push({ no: b.no, missing: ['题号重复'], detail: `第 ${b.no} 题号重复出现` })
    seen.add(b.no)
  }
  return { ok: pending.length === 0, pending, warnings, checked: blocks.length }
}

/** 在缺项题块末尾插入红色待补标记（渲染为红框，绝不静默出卷） */
function markPendingInMarkdown(markdown, pending = []) {
  if (!pending.length) return markdown
  const { prefix, blocks } = splitQuestionBlocks(markdown)
  if (!blocks.length) return markdown
  for (const p of pending) {
    const b = blocks.find((x) => Number(x.no) === Number(p.no))
    if (b) b.text = `${b.text}\n\n[[PENDING:${String(p.detail || `第 ${p.no} 题存在缺项`)}，请核对原卷]]`
  }
  return `${prefix}${blocks.map((b) => b.text).join('\n\n')}`
}

export async function parseStructuredPaper(images, options = {}) {
  if (!isDoubaoConfigured()) {
    throw new Error('视觉 OCR 未配置（DOUBAO_API_KEY / DOUBAO_VISION_MODEL），无法生成干净原卷；请配置后重试')
  }
  if (!Array.isArray(images) || !images.length) throw new Error('请至少上传一张试卷图片')

  // ★ 多帧融合：同一页连拍多张时先自动归组 ＋ 择优/中值融合（≥2 张才触发）
  if (images.length >= 2 && options.fuseFrames !== false) {
    options.onProgress?.({ phase: 'fuse', total: images.length })
    images = await fuseMultiFrame(images)
  }

  const sharp = (await import('sharp')).default
  const pageParts = []
  const warnings = []
  const allFigures = []
  const skipped = []

  for (let i = 0; i < images.length; i++) {
    const im = images[i]
    options.onProgress?.({ phase: 'ocr', page: i + 1, total: images.length })
    let raw = ''
    const pageInstruction = `这是试卷的第 ${i + 1}/${images.length} 页（${im.name || `第${i + 1}页`}）。请按输出规范还原本页所有印刷试题与几何图形占位符；忽略手写笔迹。`
    try {
      raw = await callDoubaoVisionAI(
        VISION_SYSTEM,
        pageInstruction,
        im.base64,
        im.mimeType || 'image/jpeg',
        { label: 'Doubao-StructuredPaper-OCR', timeoutMs: 180000, maxTokens: 9000, temperature: 0.1 },
      )
    } catch (e) {
      warnings.push(`第 ${i + 1} 页视觉识别失败：${e?.message || '未知错误'}；该页已留白，请核对原图。`)
      console.error('[structuredPaper] OCR 失败', { page: i + 1, error: e?.message })
    }

    const text = stripCrossPageFiller(cleanVisionOutput(raw)).slice(0, MAX_TEXT_CHARS)
    if (text.length < 30) {
      warnings.push(`第 ${i + 1} 页未识别到有效文字，已留白提示，请核对原图。`)
      pageParts.push(`> （第 ${i + 1} 页识别失败，内容留白，请核对原图）`)
      continue
    }

    // 去掉后续页重复出现的页眉标题行，只保留第一页的抬头
    const lines = text.split(/\r?\n/)
    if (i > 0 && /^#\s*(?:试卷名称|标题)?[:：]?/.test(lines[0] || '')) lines.shift()
    const { markdown, figures } = extractFigures(lines.join('\n'))
    // 跨页唯一化：不同页的视觉模型都会从 f1 开始编号，必须加页前缀，
    // 否则 PDF/Word 的占位符映射会把第二页图形错配成第一页的图。
    let localizedMarkdown = markdown
    const localizedFigures = figures.map((fig) => {
      const newId = `p${i + 1}_${fig.id}`
      localizedMarkdown = localizedMarkdown.split(`[[FIG:${fig.id}]]`).join(`[[FIG:${newId}]]`)
      return { ...fig, id: newId }
    })

    // ★ 配图必要性判定：模型 essential 标记优先，其次「如图」字面，最后由几何实体/顶点链兜底。
    //   旧版只认「如图」，把「正方体 ABCD-A₁B₁C₁D₁ 中」这类题的正图全部误杀。
    const stems = new Map(localizedFigures.map((fig) => [fig.id, stemForFigure(localizedMarkdown, fig.id)]))
    const activeFigures = []
    let textDrivenMarkdown = localizedMarkdown
    for (const fig of localizedFigures) {
      const stem = stems.get(fig.id) || ''
      if (needsFigure(stem, fig)) {
        activeFigures.push(fig)
        continue
      }
      const escaped = fig.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      textDrivenMarkdown = textDrivenMarkdown
        .replace(new RegExp(`^\\s*\\[\\[FIG:${escaped}\\]\\]\\s*\\r?\\n?`, 'm'), '')
        .split(`[[FIG:${fig.id}]]`).join('')
      skipped.push({ ...fig, status: 'skipped', reason: '题干为纯文字可解，配图判为装饰性后丢弃' })
    }
    localizedMarkdown = textDrivenMarkdown

    let meta = { width: 0, height: 0 }
    try {
      const buf = Buffer.from(String(im.base64 || ''), 'base64')
      meta = await sharp(buf, { failOn: 'none' }).rotate().metadata()
    } catch {
      /* 图片元数据读取失败时只影响裁图，不影响文本交付 */
    }

    // ★★ 配图双轨（2026-12-03）：
    //   figureMode='crop'（默认）→ 原卷 1:1 裁切，几何零失真，但拍照差/手写重时会有残留；
    //   figureMode='redraw'      → 题干驱动的矢量重绘，印刷级干净，但需过拓扑校验。
    //   老师在界面上自选，绝不替他决定。
    // 默认走专家重绘（干净且带视觉校验）；只有显式要求保真时才裁切
    // ★ 2026-12-04 事故修复：默认不再是 crop。auto = 先过脏图门禁，
    //   涂鸦/噪点/拍照痕迹一律强制走主控重绘；只有干净印刷图才允许 1:1 裁切。
    const figureMode = options.figureMode === 'redraw' ? 'redraw'
      : options.figureMode === 'crop' ? 'crop' : 'auto'
    const rawBuf = Buffer.from(String(im.base64 || ''), 'base64')
    // ★ 串行处理配图（2026-12-03）：重绘要起 GGB/Chrome，并发会互相抢进程池导致整卷卡死
    //   （实测 4 页卷并发重绘 12 分钟不返回，CPU 0%）。图数量本来就少，串行更稳。
    const cropped = []
    // ★ 单卷重绘护栏：每张图都要起 GGB + 多次视觉调用，十几张脏图串行会把请求拖到几十分钟。
    //   超过上限的脏图一律留白告警，绝不回退到涂鸦裁切。
    let redrawBudget = Math.max(1, Number(process.env.PAPER_MAX_REDRAW) || 12)
    for (const fig of activeFigures) {
      cropped.push(await (async () => {
      options.onProgress?.({ phase: 'figure', page: i + 1, id: fig.id })
      const crop = await cropFigure(sharp, rawBuf, { ...fig, page: i + 1 }, meta)
      const stem = stems.get(fig.id) || ''

      // ★ 重建卷 v2 图策略（2026-12-05）：cropOnly = 只允许原图裁切（轻清洗），
      //   禁止 specRedraw/commander/GGB/2D 任何重绘；裁切失败直接留白 + 明确提示。
      if (options.cropOnly === true) {
        if (crop.dataUrl) {
          return {
            ...crop,
            source: 'original-crop',
            caption: '原图照录',
            note: '原图照录（按题号 bbox 裁切，轻清洗去背景/红笔；未重绘）',
          }
        }
        warnings.push(`第 ${i + 1} 页图形「${fig.id}」原图裁切失败，已留白；按重建卷规则不重绘，请补清晰原图。`)
        return { ...crop, dataUrl: '', source: 'figure-missing', caption: '原图照录', redrawError: '原图裁切失败，已留白（不重绘）' }
      }

      // ★ 脏图门禁（2026-12-04）：彩色笔残留 / 墨迹密度 / 孤立噪点 + 视觉复核。
      //   命中即 need_redraw，绝不允许把带涂鸦的裁切图塞进 PDF。
      let noise = { needRedraw: false, reasons: [], deterministic: null, vision: null }
      try {
        const { assessFigureCrop } = await import('./figureNoiseGate.js')
        options.onProgress?.({ phase: 'noise', page: i + 1, id: fig.id })
        noise = await assessFigureCrop({
          dataUrl: crop.dataUrl,
          cleanStats: crop.cleanStats,
          width: crop.width,
          height: crop.height,
        })
      } catch (e) {
        console.warn('[structuredPaper] 脏图门禁异常（按脏图处理）', { id: fig.id, error: String(e?.message).slice(0, 120) })
        noise = { needRedraw: true, reasons: ['脏图门禁异常，保守重绘'], deterministic: null, vision: null }
      }
      if (noise.needRedraw) {
        warnings.push(`第 ${i + 1} 页图形「${fig.id}」检测到手写/噪点（${noise.reasons.join('；') || '画质不达标'}），已强制矢量重绘，不使用原卷裁切。`)
        console.log('[structuredPaper] 脏图→强制重绘', { id: fig.id, reasons: noise.reasons })
      }
      // ★ B0：门禁明细可解释（图形笔画/文字笔画/残留噪点/清洗模式），便于复盘与复核
      try {
        const pm = noise.deterministic?.pixels
        console.log('[structuredPaper] 脏图门禁明细', {
          id: fig.id,
          needRedraw: !!noise.needRedraw,
          reasons: noise.reasons,
          inkLayer: noise.deterministic?.inkLayer || null,
          cleanMode: noise.deterministic?.cleanMode || null,
          removedArtifacts: noise.deterministic?.removedArtifacts ?? null,
          inkRatio: pm ? Number(pm.inkRatio.toFixed(4)) : (crop.cleanStats?.inkRatio ?? null),
          residualSpecks: pm ? pm.residualSpecks : null,
          textRows: pm ? pm.textRows : null,
          textStrokes: pm ? pm.textStrokes : null,
          figureStrokes: pm ? pm.figureStrokes : null,
        })
      } catch { /* 明细失败不影响主流程 */ }

      // ★ B0：干净图 + auto 模式 → 先尝试 Tight Visual 1:1（印刷级矢量），
      //    失败才回退干净裁切。这样「干净原卷」也能得到矢量图，而不是只交付位图裁切。
      if (!noise.needRedraw && figureMode === 'auto' && redrawBudget > 0 && process.env.ENABLE_TIGHT_VISUAL !== '0') {
        const srcW0 = Number(crop.srcWidth) || 0
        if (srcW0 >= 260 && crop.dataUrl) {
          try {
            options.onProgress?.({ phase: 'redraw', page: i + 1, id: fig.id, engine: 'tight-visual' })
            const { tightVisualRedraw } = await import('./tightVisual.js')
            const tv = await Promise.race([
              tightVisualRedraw({
                stem, caption: fig.caption,
                imageBase64: String(crop.dataUrl).replace(/^data:image\/\w+;base64,/, ''),
                mimeType: 'image/png',
              }),
              new Promise((_, rej) => setTimeout(() => rej(new Error('1:1 紧复刻超时（180s）')), 180000)),
            ])
            if (tv?.accepted && tv.dataUrl) {
              redrawBudget -= 1
              console.log('[structuredPaper] 干净图 1:1 紧复刻通过原图比对', {
                id: fig.id, f1: tv.quality?.f1, ssim: tv.quality?.ssim, chamfer: tv.quality?.chamferPx, recall: tv.quality?.recall,
              })
              return {
                ...crop, dataUrl: tv.dataUrl, width: tv.width, height: tv.height,
                source: 'tight-visual', note: 'Tight Visual 1:1 紧复刻（干净图，原图比对 PASS）',
                redraw: {
                  engine: 'tight-visual', verdict: tv.quality?.verdict,
                  f1: tv.quality?.f1, ssim: tv.quality?.ssim,
                  chamfer: tv.quality?.chamferPx, recall: tv.quality?.recall,
                },
              }
            }
            console.warn('[structuredPaper] 干净图 1:1 紧复刻未通过', { id: fig.id, quality: tv?.quality })
            warnings.push(`第 ${i + 1} 页图形「${fig.id}」1:1 紧复刻未通过（F1 ${tv?.quality?.f1} / SSIM ${tv?.quality?.ssim} / chamfer ${tv?.quality?.chamferPx}px / recall ${tv?.quality?.recall}），已回退干净裁切。`)
          } catch (e) {
            console.warn('[structuredPaper] 干净图 1:1 紧复刻失败', { id: fig.id, error: String(e?.message || e).slice(0, 180) })
          }
        }
      }

      // 轨道 A：矢量重绘优先（干净优先）
      //   ① specRedraw —— 结构级：模型只说"是什么体、点在哪条棱的几分之几"，坐标由数学模板算出（最准）
      //   ② runGgbRepro —— 约束求解级：GGB 按几何约束解坐标 + SSIM 迭代（适合模板覆盖不到的组合体）
      //   ③ redrawGeometry —— 2D 兜底（函数图象走它的确定性分支）
      //   ④ 都失败 → 退回原图裁切
      if ((figureMode === 'redraw' || noise.needRedraw) && redrawBudget <= 0) {
        warnings.push(`第 ${i + 1} 页图形「${fig.id}」超过单卷重绘上限，已留白；请分批重跑该页。`)
        return fallbackOriginalCrop(crop, fig, '超过单卷重绘上限')
      }
      if (figureMode === 'redraw' || noise.needRedraw) {
        redrawBudget -= 1
        const refB64 = crop.dataUrl
          ? crop.dataUrl.replace(/^data:image\/\w+;base64,/, '')
          : String(im.base64 || '')
        const refMime = crop.dataUrl ? 'image/png' : (im.mimeType || 'image/jpeg')

        // ★ B1 低清通道（必须在主控之前）：srcW<260 时 0 次读图，只走标准重绘/留白，
        //   绝不让低清脏图进主控（主控会读图，违反「低清不读图」硬约束）。
        const srcW = Number(crop.srcWidth) || 0
        const srcH = Number(crop.srcHeight) || 0
        // ★ 低清判定（2026-12-04 修订）：仅按「裁切宽 <260px」判定标准重绘通道（0 次读图）。
        //   18_real（894×284 实拍、图形区 ≥260px）按脏图门禁走主控重绘 → 脚注为「系统重绘」。
        if (srcW > 0 && srcW < 260) {

              // ★ B1（2026-12-04）低清「标准重绘」通道：0 次读图，只用题干做标准几何体重绘。
              //   档 A：模板命中 + 几何断言通过 → source='standard-redraw' + 脚注（非原卷复刻）
              //   档 B：模板不命中/断言失败 → 留白 + 提示「请上传清晰原图」，绝不返回未验证示意图
              //   档 C：任何情况不得 unverified=true
              let std = { ok: false, reason: '未尝试' }
              if (redrawBudget > 0) {
                redrawBudget -= 1
                options.onProgress?.({ phase: 'redraw', page: i + 1, id: fig.id, engine: 'standard-redraw' })
                try {
                  const { standardRedraw } = await import('./standardRedraw.js')
                  std = await standardRedraw({ stem, caption: fig.caption })
                } catch (e) {
                  std = { ok: false, reason: String(e?.message || e).slice(0, 160) }
                }
              }
              if (std?.ok && std.dataUrl) {
                warnings.push(`第 ${i + 1} 页图形「${fig.id}」已使用「标准重绘（非原卷复刻）」，请核对图形与题干是否一致。`)
                console.log('[structuredPaper] 低清标准重绘通过', {
                  id: fig.id, srcW, srcH, shape: std.spec?.shape || null, elapsedMs: std.elapsedMs,
                })
                return {
                  ...crop, dataUrl: std.dataUrl, width: std.width, height: std.height,
                  source: 'standard-redraw',
                  note: '标准重绘（非原卷复刻）',
                  footnote: '标准重绘（非原卷复刻），请核对',
                  redraw: { engine: 'template', shape: std.spec?.shape || null, unverified: false },
                }
              }
              console.warn('[structuredPaper] 低清标准重绘失败（留白）', { id: fig.id, reason: std?.reason || '模板不命中' })
              warnings.push(`第 ${i + 1} 页图形「${fig.id}」原图仅约 ${srcW}×${srcH}px 且无法确定标准几何体（${String(std?.reason || '模板不命中').slice(0, 40)}），已留白；请上传清晰原图（让图形占画面更大、光线均匀）。`)
          return fallbackOriginalCrop(crop, fig, '低清且几何不可确定')
          return fallbackOriginalCrop(crop, fig, '低清且几何不可确定')
        }

        // ① MasterCommander（唯一带 QA + Fixer 的重绘入口）
        //   ★ 2026-12-04 断层修复：这里以前直接调 specRedraw，绕开了全部质检。
        //   现在统一走主控：确定性几何断言 + 粗粒度语义 + 画面质量，不过 QA 绝不采用。
        try {
          options.onProgress?.({ phase: 'redraw', page: i + 1, id: fig.id, engine: 'master-commander' })
          const { commander } = await import('../agent/MasterCommander.js')
          const out = await Promise.race([
            commander.run({
              agentType: 'figure',
              caseId: `paper-${fig.id}-${i + 1}`,
              payload: {
                stem, caption: fig.caption,
                imageBase64: refB64, mimeType: refMime,
                label: `试卷配图 ${fig.id}`,
                budgetMs: 240000,
              },
              expected: { stem },
            }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('主控重绘超时（250s）')), 250000)),
          ])
          if (out.status === 'success' && out.product?.dataUrl) {
            console.log('[structuredPaper] 主控重绘通过 QA', {
              id: fig.id, taskId: out.taskId, shape: out.product?.spec?.shape || null,
            })
            return {
              ...crop, dataUrl: out.product.dataUrl, width: out.product.width, height: out.product.height,
              source: 'redrawn-commander', note: '主控自愈重绘（QA 认证，印刷级矢量图）',
              footnote: '系统重绘（非原卷复刻），请核对',
              redraw: {
                engine: 'master-commander', taskId: out.taskId,
                shape: out.product?.spec?.shape || null, qa: out.qa?.verdict || null,
                attempt: out.product?.retried ? '重试后通过' : '首版通过',
              },
            }
          }
          throw new Error(`${out.status}${out.error ? `：${String(out.error).slice(0, 120)}` : ''}`)
        } catch (e) {
          console.warn('[structuredPaper] 主控重绘未通过，转专家管线', { id: fig.id, error: String(e?.message).slice(0, 180) })
        }

        // ①.5 Tight Visual 1:1 紧复刻（引擎 B，2026-12-04 主脑接管新增）
        //   模板表达不了的图形（翻折/梯形底/任意标注）以原卷裁切图为真值做 1:1 矢量复刻；
        //   交付前必须过「像素比对 + 多模态原图终审」双裁判，不过即转下一级，绝不硬塞。
        if (process.env.ENABLE_TIGHT_VISUAL !== '0') {
          const srcW = Number(crop.srcWidth) || 0
          const srcH = Number(crop.srcHeight) || 0
          {

            try {
              options.onProgress?.({ phase: 'redraw', page: i + 1, id: fig.id, engine: 'tight-visual' })
              const { tightVisualRedraw } = await import('./tightVisual.js')
              const tv = await Promise.race([
                tightVisualRedraw({ stem, caption: fig.caption, imageBase64: refB64, mimeType: refMime }),
                new Promise((_, rej) => setTimeout(() => rej(new Error('1:1 紧复刻超时（180s）')), 180000)),
              ])
              if (tv?.accepted && tv.dataUrl) {
                console.log('[structuredPaper] 1:1 紧复刻通过原图比对', {
                  id: fig.id, precision: tv.quality?.precision, labels: Object.keys(tv.spec?.labels || {}).length,
                })
                return {
                  ...crop, dataUrl: tv.dataUrl, width: tv.width, height: tv.height,
                  source: 'tight-visual',
                  note: 'Tight Visual 1:1 紧复刻（原图比对 PASS）',
                  redraw: {
                    engine: 'tight-visual', verdict: tv.quality?.verdict,
                    precision: tv.quality?.precision, aspectDelta: tv.quality?.aspectDelta,
                  },
                }
              }
              console.warn('[structuredPaper] 1:1 紧复刻未过原图比对', {
                id: fig.id, judge: tv?.quality?.judge, precision: tv?.quality?.precision,
              })
              warnings.push(`第 ${i + 1} 页图形「${fig.id}」1:1 紧复刻未过原图比对（F1 ${tv?.quality?.f1} / SSIM ${tv?.quality?.ssim} / chamfer ${tv?.quality?.chamferPx}px / recall ${tv?.quality?.recall}；judge：${String(tv?.quality?.judge?.reason || '').slice(0, 40)}），已转下一级引擎。`)
            } catch (e) {
              console.warn('[structuredPaper] 1:1 紧复刻失败', { id: fig.id, error: String(e?.message || e).slice(0, 180) })
              // ★ 失败留证：把引擎 B 实际拿到的裁切图落盘，供审计/复现（手机拍图 bbox 漂移时尤其重要）
              try {
                const dataUrl = String(crop?.dataUrl || '')
                if (dataUrl.startsWith('data:image/')) {
                  const { writeFile, mkdir } = await import('node:fs/promises')
                  const dir = process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent'
                  await mkdir(dir, { recursive: true })
                  const safeId = String(fig.id).replace(/[^\w-]/g, '_')
                  await writeFile(
                    path.join(dir, `tightvis_fail_${Date.now()}_${safeId}.png`),
                    Buffer.from(dataUrl.split(',')[1] || '', 'base64'),
                  )
                }
              } catch { /* 留证失败不影响主流程 */ }
            }
          }
        }

        // ② GGB 约束求解（带 SSIM 校验）—— 仅在前两级都未产出时兜底，
        //    并加硬超时：该链路要起 GGB applet + 多轮迭代，偶发卡死会把整卷拖垮。
        if (process.env.ENABLE_GGB_REPRO_FALLBACK === '1') {
          try {
            options.onProgress?.({ phase: 'redraw', page: i + 1, id: fig.id, engine: 'ggb-expert' })
            const rd = await Promise.race([
              expertRedraw({
                stem, caption: fig.caption, imageBase64: refB64, maxIter: 1,
                onProgress: (stage, detail) => options.onProgress?.({ phase: 'redraw-step', page: i + 1, id: fig.id, stage, detail }),
              }),
              new Promise((_, rej) => setTimeout(() => rej(new Error('GGB 重绘超时（150s）')), 150000)),
            ])
            console.log('[structuredPaper] 专家重绘完成', { id: fig.id, score: rd.score, ssim: rd.ssim })
            return {
              ...crop, dataUrl: rd.dataUrl, width: rd.width, height: rd.height,
              source: 'redrawn-expert', note: rd.note || '专家矢量重绘（约束求解 + 视觉校验），请核对图形',
              redraw: { engine: 'ggb-expert', score: rd.score, ssim: rd.ssim, iterations: rd.iterations },
            }
          } catch (e) {
            console.warn('[structuredPaper] 专家重绘未通过，降级 2D 重绘', { id: fig.id, error: String(e?.message).slice(0, 140) })
          }
        }

        // ③ 2D 兜底：仅允许「非脏图」使用（脏图禁用任何未验证示意图）
        if (!noise.needRedraw) {
          try {
            options.onProgress?.({ phase: 'redraw', page: i + 1, id: fig.id, engine: 'svg-2d' })
            const aspect = crop.width && crop.height ? crop.width / crop.height : 1.6
            const redrawn = await Promise.race([
              redrawGeometry({
                stem, caption: fig.caption, imageBase64: refB64, mimeType: refMime,
                aspect, label: `Geometry-Redraw-${fig.id}`,
              }),
              new Promise((_, rej) => setTimeout(() => rej(new Error('2D 重绘超时（100s）')), 100000)),
            ])
            return { ...crop, dataUrl: redrawn.dataUrl, width: redrawn.width, height: redrawn.height,
              source: 'redrawn', note: '2D 兜底示意图（未验证，仅供人工核对，禁止直接交付）',
              redraw: { engine: 'svg-2d', unverified: true,
                points: redrawn.spec?.points?.length || 0,
                lines: (redrawn.spec?.lines?.length || 0) + (redrawn.spec?.dashed_lines?.length || 0),
                labels: redrawn.spec?.labels?.length || 0 } }
          } catch (e) {
            console.warn('[structuredPaper] 2D 兜底失败', { id: fig.id, error: String(e?.message).slice(0, 120) })
          }
        }

        // ★ 脏图：主控/专家/2D 全部失败 → 只能留白，拒绝未验证示意图入卷
        if (noise.needRedraw) {
          warnings.push(`第 ${i + 1} 页图形「${fig.id}」脏图重绘全部失败，已留白（拒绝未验证示意图）。`)
          return fallbackOriginalCrop(crop, fig, '脏图重绘全部失败')
        }
        // ★ redraw 模式失败：同样只能留白，绝不静默退回原卷裁切
        if (figureMode === 'redraw') {
          warnings.push(`第 ${i + 1} 页图形「${fig.id}」重绘失败，已留白（拒绝未验证示意图）。`)
          return fallbackOriginalCrop(crop, fig, '重绘失败')
        }
      }

      // 轨道 B：干净裁切（仅 auto/crop 且脏图门禁放行时才允许）
      if (crop.dataUrl && !noise.needRedraw) {
        return { ...crop, source: 'original-crop', note: '原卷实拍裁切（已过脏图门禁）' }
      }
      // —— 以下仅为兜底：裁切失败才重绘 ——
      try {
        options.onProgress?.({ phase: 'redraw', page: i + 1, id: fig.id })
        const redrawn = await redrawGeometry({
          stem,
          caption: fig.caption,
          imageBase64: String(im.base64 || ''),
          mimeType: im.mimeType || 'image/jpeg',
          aspect: 1.6,
          label: `Geometry-Redraw-${fig.id}`,
        })
        console.log('[structuredPaper] 原图裁切失败，已矢量重绘兜底', { id: fig.id })
        return { ...crop, dataUrl: redrawn.dataUrl, width: redrawn.width, height: redrawn.height,
          source: 'redrawn', note: '原图裁切失败，已用 2D 兜底示意图（未验证，请人工核对）',
          redraw: { unverified: true, deterministicFunction: redrawn.spec?.source === 'deterministic-function',
            points: redrawn.spec.points?.length || 0,
            lines: (redrawn.spec.lines?.length || 0) + (redrawn.spec.dashed_lines?.length || 0),
            curves: redrawn.spec.curves?.length || 0, labels: redrawn.spec.labels?.length || 0 } }
      } catch (e) {
        // 兜底铁律：重绘失败绝不能让试卷导出报错
        console.warn('[structuredPaper] 几何重绘失败，尝试 DSL 代码成图兜底', { id: fig.id, error: e?.message })
        if (hasFigureHint(stem) || needsFigure(stem, fig)) {
          const dsl = await generateDslFromStem(stem, { label: `Geometry-DSL-${fig.id}` })
          if (dsl) {
            const drawn = await renderDsl(dsl, { style: 'textbook' })
            if (drawn.ok) {
              console.log('[structuredPaper] DSL 代码成图兜底成功', { id: fig.id })
              return { ...crop, dataUrl: drawn.dataUrl, source: 'dsl', note: '代码精绘，请核对',
                redraw: { dsl, validation: drawn.validation } }
            }
          }
        }
        // 全部失败 → 留空，由下方统一给出「图形缺失」显式警告（绝不静默）
        return fallbackOriginalCrop(crop, fig, String(e?.message || '重绘失败'))
      }
      })())
    }
    for (const fig of cropped) {
      if (!fig.dataUrl) {
        warnings.push(`第 ${i + 1} 页图形「${fig.id}」未能精确裁切，原位置已留白，请核对原图。`)
      }
    }
    allFigures.push(...cropped)

    // ★ 视觉模型直接输出的 [[DSL:...]]：代码引擎渲染成 [[FIG:dsl_N]]，参与后续 PDF/Word 图文混排
    const dslRendered = await replaceDslBlocks(localizedMarkdown, {
      mode: 'markdown', style: 'textbook',
      fallbackImage: cropped.find((f) => f.dataUrl)?.dataUrl || '',
    })
    let pageMarkdown = dslRendered.text
    allFigures.push(...dslRendered.figures)
    if (dslRendered.stats.warned) {
      warnings.push(`第 ${i + 1} 页有 ${dslRendered.stats.warned} 处 DSL 图渲染失败且无原图，已留白警告。`)
    }
    // 卡片式留白：有占位符但裁切失败时，正文里给出明确提示而不是源码
    for (const fig of cropped.filter((f) => !f.dataUrl)) {
      pageMarkdown = pageMarkdown.replace(
        `[[FIG:${fig.id}]]`,
        `> （图形 ${fig.id} 提取失败，已留白，请核对原图）`,
      )
    }
    pageParts.push(pageMarkdown)
    options.onProgress?.({ phase: 'done-page', page: i + 1, total: images.length })
  }

  allFigures.push(...skipped)
  // ★ 交稿前清洗：题干查重 / 填空标点 / 选项规整，避免「第 9 题出现两次」与一行一选项
  const cleaned = normalizeExamMarkdown(stripCrossPageFiller(stitchPageParts(pageParts)).replace(/\n{4,}/g, '\n\n\n').trim())
  // ★ 重建卷 v2：合并后按印刷题号数值升序重排（禁止按上传/文件名顺序）
  const combined = sortQuestionBlocks(cleaned.markdown)
  const removedFigIds = new Set(cleaned.removedFigureIds.map((id) => String(id).toLowerCase()))
  const finalFigures = allFigures.filter((f) => !removedFigIds.has(String(f.id).toLowerCase()))
  if (cleaned.stats.removed || cleaned.stats.merged) {
    console.log('[structuredPaper] 题干查重完成', cleaned.stats)
  }
  const title = detectTitle(combined, options.fallbackTitle)
  // pandoc 依赖空行分段：题号/选项/图形占位符必须独立成段，
  // 否则 Word 里 10 个选项会挤成同一个段落，破坏原卷排版。
  const body = combined
    .replace(/^#\s*(?:试卷名称|标题)?[:：]?\s*.+\n?/m, '')
    .replace(/\n(?=(?:\d+\s*[.．、]|[A-Ha-h]\s*[.．、]|\[\[FIG:))/g, '\n\n')
    .replace(/(\[\[FIG:[^\]]+\]\])\n/g, '$1\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  // 若模型把标题行写成了「# 试卷名称：xxx」，保留抬头样式给导出引擎
  let markdown = `# ${title}\n\n${body}\n`

  const mathCount = (markdown.match(/\$[^$\n]+\$/g) || []).length
  const questionCount = (markdown.match(/^\s*\d+\s*[.．、]/gm) || []).length
  if (!questionCount) warnings.push('未识别到标准题号，请检查上传图片是否为试卷正文。')
  // 选项完整性体检：跨页截断的题必须让老师看见，而不是悄悄少两个选项
  try {
    const optIssues = auditChoiceOptions(markdown)
    for (const w of optIssues) warnings.push(w)
    if (optIssues.length) console.warn('[structuredPaper] 选项缺失', optIssues)
  } catch { /* 体检失败不影响主流程 */ }

  // ★ 重建卷 v2 完整性校验（选项/小问/图）——缺项列入 pending，由 render 入口拦截
  let completeness = { ok: true, pending: [], warnings: [], checked: 0 }
  try {
    completeness = auditPaperCompleteness(markdown, finalFigures)
    for (const w of completeness.warnings || []) warnings.push(w)
    for (const p of completeness.pending || []) warnings.push(`待补：${p.detail}`)
    if (completeness.pending?.length) console.warn('[structuredPaper] 完整性待补', completeness.pending)
  } catch (e) {
    warnings.push(`完整性校验异常：${String(e?.message || e).slice(0, 120)}`)
  }
  // 缺项题块标红「待补」，PDF 会打印红框，不静默
  if (completeness.pending && completeness.pending.length) {
    markdown = markPendingInMarkdown(markdown, completeness.pending)
  }

  return {
    title,
    markdown,
    figures: finalFigures,
    warnings,
    completeness,
    pending: completeness.pending || [],
    pages: images.length,
    stats: {
      mathCount,
      questionCount,
      duplicatesRemoved: cleaned.stats.removed,
      duplicatesMerged: cleaned.stats.merged,
      figureCount: finalFigures.filter((f) => !!f.dataUrl).length,
      failedFigures: finalFigures.filter((f) => !f.dataUrl && f.status !== 'skipped').length,
      skippedFigures: skipped.length,
      /** 原卷裁切（1:1 保真）——这是主路径，验收时要求尽量等于 figureCount */
      originalCropFigures: finalFigures.filter((f) => f.source === 'original-crop').length,
      commanderRedrawFigures: finalFigures.filter((f) => f.source === 'redrawn-commander').length,
      /** Tight Visual 1:1 紧复刻（原图比对 PASS）的图数 */
      tightVisualFigures: finalFigures.filter((f) => f.source === 'tight-visual').length,
      /** 低清「标准重绘」（模板命中 + 几何断言通过，带「非原卷复刻」脚注）的图数 */
      standardRedrawFigures: finalFigures.filter((f) => f.source === 'standard-redraw').length,
      unverifiedSchematicFigures: finalFigures.filter((f) => f.redraw?.unverified === true).length,
      dirtyForcedRedraw: finalFigures.filter((f) => f.redraw?.engine === 'master-commander').length,
      redrawnFigures: finalFigures.filter((f) => f.source === 'redrawn').length,
      /** 专家级 GGB 重绘（约束求解 + SSIM 校验达标）的图数 */
      expertRedrawFigures: finalFigures.filter((f) => f.source === 'redrawn-expert').length,
      redrawFallbacks: finalFigures.filter((f) => f.source === 'figure-missing').length,
    },
  }
}

/** 从请求体还原已有结构化结果（前端传回，避免二次 OCR 付费） */
export function normalizeStructuredInput(input) {
  if (!input || typeof input !== 'object') return null
  const cleaned = normalizeExamMarkdown(String(input.markdown || '').trim())
  const markdown = cleaned.markdown
  if (!markdown || markdown.length < 20) return null
  const removedIds = new Set(cleaned.removedFigureIds.map((id) => String(id).toLowerCase()))
  // ★ 2026-12-04：旧缓存里的 original-crop 没有经过脏图门禁（note 无标记），
  //   一律废弃，绝不让历史涂鸦裁切图借「复用结构化结果」再次混进 PDF。
  let staleCrops = 0
  const figures = Array.isArray(input.figures)
    ? input.figures
      .filter((f) => f && typeof f.id === 'string' && !removedIds.has(String(f.id).toLowerCase())
        && typeof f.dataUrl === 'string'
        && (f.dataUrl.startsWith('data:image/') || /^https?:\/\//i.test(f.dataUrl)))
      .map((f) => {
        const source = String(f.source || '')
        const note = String(f.note || '')
        const staleCrop = source === 'original-crop' && !note.includes('已过脏图门禁')
        if (staleCrop) staleCrops += 1
        return {
          id: f.id,
          // 旧裁切图直接清空 dataUrl → 导出时走缺图告警，而不是印出涂鸦
          dataUrl: staleCrop ? '' : f.dataUrl,
          caption: String(f.caption || '几何图形'),
          page: Number(f.page) || 1,
          // 来源标记必须透传：PDF/Word 靠它给 AI 重绘图加人工核对灰字
          source: staleCrop ? 'rejected-dirty' : source,
          note: staleCrop ? '旧版裁切图未过脏图门禁，已废弃' : note,
          redraw: f.redraw && typeof f.redraw === 'object' ? f.redraw : undefined,
          // 脚注分级（2026-12-04）：标准重绘 / 系统重绘；tight-visual 与 original-crop 不加脚注
          footnote: source === 'standard-redraw'
            ? String(f.footnote || '标准重绘（非原卷复刻），请核对')
            : (source === 'redrawn-commander' || source === 'expert-redraw'
              ? String(f.footnote || '系统重绘（非原卷复刻），请核对')
              : undefined),
        }
      })
      .filter((f) => !!f.dataUrl)
    : []
  const warnings = Array.isArray(input.warnings) ? input.warnings.map(String).slice(0, 30) : []
  if (staleCrops) warnings.push(`已废弃 ${staleCrops} 张旧版裁切图（未过脏图门禁），请重新解析以生成矢量重绘图。`)
  return {
    markdown,
    title: String(input.title || detectTitle(markdown)).trim() || '试卷',
    figures,
    warnings,
  }
}
