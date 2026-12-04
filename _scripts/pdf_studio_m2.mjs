import fs from 'node:fs'
import { pdfBufferToImages } from '../teacher-api/server/student/pdfToImages.js'
const res = await pdfBufferToImages(fs.readFileSync('_reports/走查/教辅书_公式v2.pdf'), { scale: 2, maxPages: 4 })
const imgs = Array.isArray(res) ? res : (res?.images || [])
imgs.forEach((im, i) => fs.writeFileSync(`_reports/走查/16_公式v2_第${i+1}页.png`, Buffer.from(im.base64, 'base64')))
console.log('PAGES', imgs.length)
