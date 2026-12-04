import fs from 'node:fs'
import path from 'node:path'
import { pdfBufferToImages } from '../teacher-api/server/student/pdfToImages.js'
const src = '_reports/走查/验收试卷_真实导出.pdf'
const out = '_reports/走查'
const buf = fs.readFileSync(src)
const res = await pdfBufferToImages(buf, { scale: 2, maxPages: 6 })
const imgs = Array.isArray(res) ? res : (res?.images || [])
imgs.forEach((im, i) => {
  fs.writeFileSync(path.join(out, `07_试卷_第${i + 1}页.png`), Buffer.from(im.base64, 'base64'))
})
console.log('PAGES', imgs.length)
