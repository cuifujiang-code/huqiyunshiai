import fs from 'node:fs'
import { pdfBufferToImages } from '../teacher-api/server/student/pdfToImages.js'
const res = await pdfBufferToImages(fs.readFileSync('_reports/走查/fig_position_test.pdf'), { scale: 2, maxPages: 3 })
const imgs = Array.isArray(res) ? res : (res?.images || [])
imgs.forEach((im, i) => fs.writeFileSync(`_reports/走查/09_图片定位测试_第${i+1}页.png`, Buffer.from(im.base64, 'base64')))
console.log('PAGES', imgs.length)
