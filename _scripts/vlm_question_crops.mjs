// vlm_question_crops.mjs — 逐题裁块 VLM 二次识别（19 题）
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = process.env.REPO_ROOT || path.resolve(process.cwd())
const OUT = path.join(REPO, '_eval', 'round3_acceptance', 'rebuild_v3_20261205')
const CROPS = path.join(OUT, 'vlm_crops')
const RES = path.join(OUT, 'vlm_questions')
mkdirSync(RES, { recursive: true })
const { callDoubaoVisionAI } = await import(pathToFileURL(path.join(REPO, 'teacher-api', 'server', 'doubaoClient.js')).href)

const SYSTEM = '你是严谨的试卷识别器。只输出题目内容，不要解释。'
const PROMPT = `识别这张题块图片中的【印刷题目】：
1) 忽略所有手写、批注、红蓝笔、勾画、答案笔迹；
2) 输出该题印刷内容的 markdown：题干+选项，公式用 $...$，保留换行；
3) 看不清用 [?] 标记，不猜写；只输出内容本身（不要输出题号前缀以外的解释）。`

const files = readdirSync(CROPS).filter((f) => f.endsWith('.png')).sort()
for (const f of files) {
  const m = f.match(/^(real\d+)_q(\d+)\.png$/)
  if (!m) continue
  const key = `${m[1]}_q${m[2]}`
  const b64 = readFileSync(path.join(CROPS, f)).toString('base64')
  try {
    const raw = await callDoubaoVisionAI(SYSTEM, PROMPT, b64, 'image/png', { maxTokens: 2048, temperature: 0.01 })
    writeFileSync(path.join(RES, `${key}.md`), String(raw || '').trim(), 'utf8')
    console.log(key, 'chars', String(raw || '').length)
  } catch (e) {
    console.error(key, 'FAIL', String(e?.message || e).slice(0, 160))
  }
}
process.exit(0)
