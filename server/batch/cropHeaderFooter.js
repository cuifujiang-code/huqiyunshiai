/**
 * cropHeaderFooter.js —— OCR 前的页眉页脚裁切（任务二兜底处理）
 * ------------------------------------------------------------------
 * 合规原则：仅裁掉顶部/底部固定比例的区域（Logo/页眉页脚聚集区），
 * 不做任何像素级「洗白/去水印」，正文原样交给视觉模型转录。
 * 使用 sharp（teacher-api 已安装）。
 */
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(pathToFileURL('E:/华祺云师AI/teacher-api/package.json'))
const sharp = require('sharp')

/**
 * @param {Buffer} buf 图片 buffer
 * @param {{topRatio?:number, bottomRatio?:number}} opt 裁掉的顶部/底部比例（默认各 6%）
 * @returns {Promise<Buffer>} PNG buffer
 */
export async function cropHeaderFooter(buf, opt = {}) {
  const topRatio = Number(opt.topRatio ?? 0.06)
  const bottomRatio = Number(opt.bottomRatio ?? 0.06)
  const img = sharp(buf, { failOn: 'none' })
  const { width, height } = await img.metadata()
  if (!width || !height) throw new Error('无法读取图片尺寸')
  const top = Math.round(height * Math.max(0, Math.min(0.2, topRatio)))
  const bottom = Math.round(height * Math.max(0, Math.min(0.2, bottomRatio)))
  const cropHeight = height - top - bottom
  if (cropHeight < height * 0.5) throw new Error('裁切后高度不足 50%，跳过裁切')
  return await sharp(buf, { failOn: 'none' })
    .extract({ left: 0, top, width, height: cropHeight })
    .png()
    .toBuffer()
}

export default cropHeaderFooter
