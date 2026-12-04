/**
 * figureNoiseGate.js —— 原卷切图的「脏图门禁」
 * =================================================
 * 背景（2026-12-04 真实事故）：
 *   试卷工具箱默认 figureMode='crop'，把原卷裁切图（即使去过红笔）直接塞进 PDF。
 *   学生手写涂鸦、黑色噪点、拍照阴影全被印进新试卷，纯代码投影校验和主控重绘全成摆设。
 *
 * 本模块职责：判定一张裁切图是否「脏到不能印」。
 *   ① 确定性指标（零成本）：彩色笔残留率、墨迹密度、孤立噪点数
 *   ② 视觉复核（可选）：手写涂鸦 / 黑噪点 / 拍照裁剪痕迹
 * 任一命中 → needRedraw=true，调用方必须走 MasterCommander 重绘，绝不允许回退到原图裁切。
 */
import { callDoubaoVisionAI } from '../doubaoClient.js'

/** 确定性阈值（按大量教材/试卷切图实测校准） */
const RED_PEN_RATIO_MAX = 0.0035   // 清洗后仍残留 >0.35% 彩色笔迹 → 脏
const INK_RATIO_MAX = 0.14         // 墨迹密度 >14% → 涂鸦/阴影
const SPECK_MIN = 90               // 孤立噪点数量下限
const SPECK_RATIO = 0.00022        // 或按像素比例

/**
 * @param {object} cleanStats cropFigure 的 cleanStats
 * @param {{width?:number,height?:number}} size
 */
export function assessCropNoise(cleanStats = {}, { width = 0, height = 0 } = {}) {
  const reasons = []
  const red = Number(cleanStats.coloredPenRatio)
  if (Number.isFinite(red) && red > RED_PEN_RATIO_MAX) {
    reasons.push(`残留彩色笔迹 ${(red * 100).toFixed(2)}%`)
  }
  const ink = Number(cleanStats.inkRatio)
  if (Number.isFinite(ink) && ink > INK_RATIO_MAX) {
    reasons.push(`墨迹密度 ${(ink * 100).toFixed(1)}%（疑似涂鸦/阴影）`)
  }
  const specks = Number(cleanStats.specksRemoved)
  const px = Math.max(1, Number(width) * Number(height))
  if (Number.isFinite(specks) && specks > Math.max(SPECK_MIN, px * SPECK_RATIO)) {
    reasons.push(`孤立噪点 ${specks} 个`)
  }
  return { noisy: reasons.length > 0, reasons }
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
  const deterministic = assessCropNoise(cleanStats, { width, height })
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
