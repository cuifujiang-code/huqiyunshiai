/**
 * 绘图智能体 · 极致断言
 * ------------------------------------------------------------------
 * 铁律（用户定义）：
 *   1. 原图提取的图片宽高比必须与原图误差 < 2%。
 *   2. GGB 生成的图必须通过 Vision 模型拓扑审查（PASS）。
 */
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PARENT = path.resolve(HERE, '..', '..')
const APP_ROOT = path.basename(PARENT) === 'teacher-api' ? PARENT : path.join(PARENT, 'teacher-api')
const sharp = (await import(
  pathToFileURL(path.join(APP_ROOT, 'node_modules/sharp/lib/index.js')).href
)).default
const { checkGgbStructureSanity } = await import(
  pathToFileURL(path.join(APP_ROOT, 'server/paperTools/figureVisionQA.js')).href
)

/** 原图比例断言：输入图 vs 清洗输出图，宽高比相对误差 < 2% */
export async function assertAspectPreserved({ case_id = '', inputPath, outputPath }) {
  try {
    const a = await sharp(inputPath).metadata()
    const b = await sharp(outputPath).metadata()
    if (!a.width || !a.height || !b.width || !b.height) {
      return { agent: 'draw', case_id, passed: false, checks: [{ key: 'aspect', label: '宽高比保持', pass: false, detail: '读取尺寸失败' }], score: 0 }
    }
    const rIn = a.width / a.height
    const rOut = b.width / b.height
    const errPct = Math.abs(rOut - rIn) / rIn * 100
    const ok = errPct < 2
    return {
      agent: 'draw', case_id, passed: ok, score: ok ? 100 : 0,
      checks: [{
        key: 'aspect', label: '宽高比误差<2%', pass: ok,
        detail: `原 ${a.width}x${a.height}(${rIn.toFixed(3)}) → 出 ${b.width}x${b.height}(${rOut.toFixed(3)})，误差 ${errPct.toFixed(2)}%`,
      }],
      aspect_error_pct: Number(errPct.toFixed(3)),
    }
  } catch (e) {
    return { agent: 'draw', case_id, passed: false, score: 0, checks: [{ key: 'aspect', label: '宽高比保持', pass: false, detail: (e?.message || e).slice(0, 80) }] }
  }
}

/** GGB 拓扑审查：Vision 判定结构合理性 */
export async function assertGgbVision({ case_id = '', stem, frameBase64, mimeType = 'image/png' }) {
  if (!frameBase64) {
    return { agent: 'draw', case_id, passed: false, score: 0, checks: [{ key: 'ggb_vision', label: 'GGB 拓扑审查', pass: false, detail: '无关键帧图' }] }
  }
  try {
    const r = await checkGgbStructureSanity({ stem, imageBase64: frameBase64, mimeType, timeoutMs: 30000 })
    const ok = r.verdict === 'PASS'
    return {
      agent: 'draw', case_id, passed: ok, score: ok ? 100 : 0,
      checks: [{
        key: 'ggb_vision', label: 'GGB 拓扑审查', pass: ok,
        detail: `${r.verdict}｜${r.reason || ''}${r.structureSays ? '｜' + r.structureSays : ''}`,
      }],
      vision: r,
    }
  } catch (e) {
    return { agent: 'draw', case_id, passed: false, score: 0, checks: [{ key: 'ggb_vision', label: 'GGB 拓扑审查', pass: false, detail: (e?.message || e).slice(0, 80) }] }
  }
}

export default { assertAspectPreserved, assertGgbVision }
