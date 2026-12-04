// vlm_second_pass.mjs — 4 页照片 VLM 二次识别（逐题 bbox + 文本），容错修复 JSON
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = process.env.REPO_ROOT || path.resolve(process.cwd())
const REAL = path.join(REPO, '_eval', 'round3_fixtures', 'real')
const OUT = path.join(REPO, '_eval', 'round3_acceptance', 'rebuild_v3_20261205', 'vlm')
mkdirSync(OUT, { recursive: true })
const { callDoubaoVisionAI } = await import(pathToFileURL(path.join(REPO, 'teacher-api', 'server', 'doubaoClient.js')).href)

const SYSTEM = '你是严谨的试卷 OCR/结构化识别器。只输出 JSON。'
const PROMPT = `识别这张试卷照片中的【印刷题目】。要求：
1) 忽略所有手写、批注、红/蓝笔勾画、草稿图、答案笔迹；
2) 返回 JSON：{"questions":[{"no":1,"bbox":[x1,y1,x2,y2],"text_md":"..."}]}
   - bbox 为该题在图像中的外接框，坐标归一化到 0-1000（x,y），必须 4 个数字、逗号分隔；
   - text_md 为该题印刷内容（含选项 A. B. C. D.），公式用 $...$，保留换行；
3) 按题号升序；看不清的内容用 [?] 标记，不要猜写或编造；
4) 只输出 JSON 对象本身。`

function normalizeJsonText(text) {
  // 1) bbox 值统一成 4 数字数组（兼容 [92 163, 871 212] / 86, 383, 869, 444 / [30, 481 876 523]）
  text = text.replace(/"bbox"\s*:\s*([^"]*?)\s*,\s*"text_md"/g, (m, inner) => {
    const nums = String(inner).match(/-?\d+(?:\.\d+)?/g) || []
    if (nums.length >= 4) return `"bbox":[${nums.slice(0, 4).map(Number).join(',')}],"text_md"`
    return m
  })
  // 2) 修复裸反斜杠（LaTeX 未转义）
  text = text.replace(/\\(?!["\\/bfnrtu])/g, '\\\\')
  return text
}

const pages = ['real01', 'real02', 'real03', 'real04']
for (const pid of pages) {
  const b64 = readFileSync(path.join(REAL, `${pid}.jpg`)).toString('base64')
  try {
    const raw = await callDoubaoVisionAI(SYSTEM, PROMPT, b64, 'image/jpeg', { maxTokens: 8192, temperature: 0.01 })
    let text = String(raw || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()
    const i = text.indexOf('{'), j = text.lastIndexOf('}')
    if (i >= 0 && j > i) text = text.slice(i, j + 1)
    text = normalizeJsonText(text)
    const data = JSON.parse(text)
    writeFileSync(path.join(OUT, `${pid}_vlm.json`), JSON.stringify(data, null, 1), 'utf8')
    console.log(pid, 'questions', (data.questions || []).length, 'nos', (data.questions || []).map((q) => q.no).join(','))
  } catch (e) {
    console.error(pid, 'VLM FAIL', String(e?.message || e).slice(0, 300))
  }
}
process.exit(0)
