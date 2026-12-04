/**
 * figureNoiseGate.js —— 原卷切图的「脏图门禁」
 * =================================================
 * 背景（2026-12-04 真实事故）：
 *   试卷工具箱默认 figureMode='crop'，把原卷裁切图（即使去过红笔）直接塞进 PDF。
 *   学生手写涂鸦、黑色噪点、拍照阴影全被印进新试卷，纯代码投影校验和主控重绘全成摆设。
 *
 * 本模块职责：判定一张裁切图是否「脏到不能印」。
 *   ① 像素级确定性分析（B0，2026-12-04 重写）：区分「图形笔画 / 文字笔画 / 孤立噪点」，
 *      只有【清洗后残留】的脏点才判脏；被清洗掉的压缩噪点不计入（它们根本不会印出来）。
 *   ② 视觉复核（可选）：手写涂鸦 / 黑噪点 / 拍照裁剪痕迹
 * 任一命中 → needRedraw=true，调用方必须走 MasterCommander 重绘，绝不允许回退到原图裁切。
 */
import { callDoubaoVisionAI } from '../doubaoClient.js'

/** 确定性阈值（按大量教材/试卷切图实测校准） */
const RED_PEN_RATIO_MAX = 0.0035   // 清洗后仍残留 >0.35% 彩色笔迹 → 脏
const INK_RATIO_MAX = 0.16         // 墨迹密度 >16% → 涂鸦/阴影
const RESIDUAL_SPECK_MIN = 40      // 清洗后残留孤立噪点数量下限
const RESIDUAL_SPECK_RATIO = 0.0003
const TEXT_ROW_MIN_COMPONENTS = 6  // 同一基线上 ≥6 个相似小笔画 → 判定为文字行（图形字母标注行最多 3~4 个）
const TEXT_ROWS_DIRTY = 1          // 裁切里出现 1 行完整文字 → 裁切框吞了题干文字
const TEXT_STROKES_DIRTY = 24
const MIN_INK_RATIO = 0.008        // 清洗后墨迹 <0.8% → 疑似图形缺失/清洗退化

/**
 * 像素级分析：连通域 → 分类「图形笔画 / 文字笔画 / 孤立噪点」。
 * 说明（可解释计数）：
 *   · textStroke：高度 6~60px、宽 ≤70px、非细长（长宽比 ≤6）、填充度 <0.92 的小笔画；
 *     且同基线上 ≥4 个高度相近的笔画 → 归入文字行。
 *   · residualSpeck：面积 <14px 且不属于文字行/图形笔画 → 印刷噪点（清洗没清干净）。
 *   · figureStroke：其余（长线/大块/细长线段）。
 * @param {string} dataUrl 清洗后的裁切图
 */
async function analyzeCropPixels(dataUrl) {
  const b64 = String(dataUrl).replace(/^data:[^;]+;base64,/, '')
  if (!b64) return null
  const sharp = (await import('sharp')).default
  const { data, info } = await sharp(Buffer.from(b64, 'base64'), { failOn: 'none' })
    .greyscale().raw().toBuffer({ resolveWithObject: true })
  const w = info.width
  const h = info.height
  const px = w * h
  if (!px) return null
  const ink = new Uint8Array(px)
  let inkCount = 0
  for (let i = 0; i < px; i++) {
    if (data[i] < 128) { ink[i] = 1; inkCount++ }
  }
  // —— 连通域（8 邻域，迭代栈，避免深递归）——
  const labels = new Int32Array(px).fill(-1)
  const comps = []
  const stack = new Int32Array(px)
  for (let start = 0; start < px; start++) {
    if (!ink[start] || labels[start] !== -1) continue
    const id = comps.length
    let sp = 0
    stack[sp++] = start
    labels[start] = id
    let area = 0, x0 = w, y0 = h, x1 = -1, y1 = -1
    while (sp > 0) {
      const idx = stack[--sp]
      const x = idx % w
      const y = (idx - x) / w
      area++
      if (x < x0) x0 = x
      if (y < y0) y0 = y
      if (x > x1) x1 = x
      if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          const ni = ny * w + nx
          if (ink[ni] && labels[ni] === -1) { labels[ni] = id; stack[sp++] = ni }
        }
      }
    }
    const cw = x1 - x0 + 1
    const ch = y1 - y0 + 1
    comps.push({ area, x0, y0, x1, y1, w: cw, h: ch, aspect: Math.max(cw, ch) / Math.max(1, Math.min(cw, ch)), fill: area / Math.max(1, cw * ch) })
  }

  // —— 文字笔画候选 + 行聚类（按底部基线）——
  const textCand = comps.filter((c) => c.h >= 6 && c.h <= 60 && c.w <= 70 && c.aspect <= 6 && c.area >= 8 && c.fill < 0.92)
  const rows = new Map()
  for (const c of textCand) {
    const key = Math.round((c.y1 + 1) / 3)
    let row = rows.get(key)
    if (!row) { row = []; rows.set(key, row) }
    row.push(c)
  }
  let textRows = 0
  let textStrokes = 0
  for (const row of rows.values()) {
    // 同一行内高度要相近（±35%），且数量够多才算文字行
    const hs = row.map((c) => c.h).sort((a, b) => a - b)
    const med = hs[Math.floor(hs.length / 2)]
    const similar = row.filter((c) => c.h >= med * 0.65 && c.h <= med * 1.35)
    if (similar.length >= TEXT_ROW_MIN_COMPONENTS) {
      textRows += 1
      textStrokes += similar.length
      for (const c of similar) c._text = true
    }
  }

  let residualSpecks = 0
  let figureStrokes = 0
  let residualSpeckPx = 0
  for (const c of comps) {
    if (c._text) continue
    const isFigure = c.w > 70 || c.h > 60 || c.aspect > 6 || c.area > 600
    if (isFigure) { figureStrokes += 1; continue }
    if (c.area < 14) { residualSpecks += 1; residualSpeckPx += c.area }
    else figureStrokes += 1
  }
  return {
    width: w, height: h, px,
    inkRatio: inkCount / px,
    components: comps.length,
    figureStrokes,
    textRows,
    textStrokes,
    residualSpecks,
    residualSpeckRatio: (residualSpeckPx + residualSpecks * 12) / px,
  }
}

/**
 * 确定性门禁（异步：需要解码裁切图像素）。
 * @param {object} cleanStats cropFigure 的 cleanStats（含 inkLayer/cleanMode/specksRemoved）
 * @param {string} dataUrl 清洗后的裁切图 dataURL
 * @param {{width?:number,height?:number}} size
 */
export async function assessCropNoise(cleanStats = {}, { width = 0, height = 0, dataUrl = '' } = {}) {
  const reasons = []
  const red = Number(cleanStats.coloredPenRatio)
  if (Number.isFinite(red) && red > RED_PEN_RATIO_MAX) {
    reasons.push(`残留彩色笔迹 ${(red * 100).toFixed(2)}%`)
  }
  const ink = Number(cleanStats.inkRatio)
  if (Number.isFinite(ink) && ink > INK_RATIO_MAX) {
    reasons.push(`墨迹密度 ${(ink * 100).toFixed(1)}%（疑似涂鸦/阴影）`)
  }
  if (Number.isFinite(ink) && ink < MIN_INK_RATIO) {
    reasons.push(`清洗后墨迹仅 ${(ink * 100).toFixed(2)}%（疑似图形缺失/清洗退化）`)
  }
  let pixels = null
  try {
    pixels = dataUrl ? await analyzeCropPixels(dataUrl) : null
  } catch (e) {
    pixels = null
    console.warn('[figureNoiseGate] 像素分析失败（退化为 cleanStats 判据）', { error: String(e?.message || e).slice(0, 120) })
  }
  if (pixels) {
    const px = pixels.px
    const speckLimit = Math.max(RESIDUAL_SPECK_MIN, px * RESIDUAL_SPECK_RATIO)
    if (pixels.residualSpecks > speckLimit) {
      reasons.push(`残留孤立噪点 ${pixels.residualSpecks} 个（面积<14px、非文字行）`)
    }
    if (pixels.textRows >= TEXT_ROWS_DIRTY || pixels.textStrokes >= TEXT_STROKES_DIRTY) {
      reasons.push(`裁切混入题干文字 ${pixels.textRows} 行（${pixels.textStrokes} 笔画），裁切框需收紧`)
    }
  } else {
    // 像素分析不可用时，退回旧判据（保守）
    const specks = Number(cleanStats.specksRemoved)
    const spx = Math.max(1, Number(width) * Number(height))
    if (Number.isFinite(specks) && specks > Math.max(200, spx * 0.0005)) reasons.push(`孤立噪点 ${specks} 个`)
  }
  return {
    noisy: reasons.length > 0,
    reasons,
    pixels,
    removedArtifacts: Number(cleanStats.specksRemoved) || 0,
    inkLayer: cleanStats.inkLayer || null,
    cleanMode: cleanStats.cleanMode || null,
  }
}

const CROP_SYSTEM = `你是试卷配图的印前质检员。判断这张「从原卷照片裁下来的图」能否直接印进新试卷。

只查五项，任一命中即 REJECT：
1. 手写痕迹：铅笔/钢笔/红蓝笔的涂鸦、划线、圈注、箭头、草稿辅助线。
2. 黑色噪点：污渍、墨点、纸张纹理、阴影、摩尔纹、扫描噪点。
3. 拍照裁剪产物：明显透视倾斜、边缘残缺、灰黄底色、光照不均、模糊发虚。
4. 图形残缺：顶点/字母标签被裁掉，或线条断裂无法辨认。
5. 非图形内容：题干文字条、选项文字、页眉页脚、二维码、水印。

只有「干净、规整、黑白分明、四边完整」的印刷线稿才 PASS。
不要判断几何是否正确（由代码负责）。

只输出 JSON：
{"verdict":"PASS"或"REJECT","quality":"clean|handwritten|noisy|photo|incomplete","reasons":["不超过20字","..."]}`

/**
 * 视觉复核裁切图（不可用时不阻塞：返回 UNKNOWN）
 * @param {{imageBase64:string, mimeType?:string, timeoutMs?:number, signal?:AbortSignal}} opts
 */
export async function checkCropQualityVision({ imageBase64, mimeType = 'image/png', timeoutMs = 30000, signal } = {}) {
  if (!imageBase64) return { verdict: 'UNKNOWN', quality: '', reasons: ['无图'] }
  try {
    const raw = await Promise.race([
      callDoubaoVisionAI(CROP_SYSTEM, '请审查这张裁切图能否直接印刷，按要求输出 JSON。', imageBase64, mimeType, {
        temperature: 0.05, maxTokens: 400, label: 'Crop-NoiseGate', signal,
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('vision timeout')), timeoutMs)),
    ])
    const text = typeof raw === 'string' ? raw : (raw?.text || raw?.content || JSON.stringify(raw))
    const s = String(text)
    const i = s.indexOf('{')
    const j = i >= 0 ? JSON.parse(s.slice(i, s.lastIndexOf('}') + 1)) : null
    if (j && (j.verdict === 'PASS' || j.verdict === 'REJECT')) {
      return {
        verdict: j.verdict,
        quality: String(j.quality || '').slice(0, 20),
        reasons: Array.isArray(j.reasons) ? j.reasons.map((x) => String(x).slice(0, 40)).slice(0, 4) : [],
      }
    }
    return { verdict: 'UNKNOWN', quality: '', reasons: ['质检响应无法解析'] }
  } catch (e) {
    return { verdict: 'UNKNOWN', quality: '', reasons: [`视觉质检不可用：${String(e?.message || e).slice(0, 50)}`] }
  }
}

/**
 * 综合判定：确定性优先，边界情况交视觉复核。
 * @param {{dataUrl?:string, cleanStats?:object, width?:number, height?:number, useVision?:boolean, signal?:AbortSignal}} opts
 * @returns {Promise<{needRedraw:boolean, reasons:string[], deterministic:object, vision:object|null}>}
 */
export async function assessFigureCrop({ dataUrl = '', cleanStats = {}, width = 0, height = 0, useVision = true, signal } = {}) {
  const deterministic = await assessCropNoise(cleanStats, { width, height, dataUrl })
  if (deterministic.noisy) {
    return { needRedraw: true, reasons: deterministic.reasons, deterministic, vision: null }
  }
  if (!useVision || !dataUrl) {
    return { needRedraw: false, reasons: [], deterministic, vision: null }
  }
  const b64 = String(dataUrl).replace(/^data:[^;]+;base64,/, '')
  const vision = await checkCropQualityVision({ imageBase64: b64, signal })
  if (vision.verdict === 'REJECT') {
    return {
      needRedraw: true,
      reasons: [...(vision.reasons.length ? vision.reasons : [`视觉判定 ${vision.quality || '不干净'}`])],
      deterministic, vision,
    }
  }
  return { needRedraw: false, reasons: [], deterministic, vision }
}

export default { assessCropNoise, checkCropQualityVision, assessFigureCrop }
