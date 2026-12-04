/**
 * server/paperTools/explainScript.js —— 讲解脚本与动画分镜生成
 *
 * 产出结构（供前端渲染动画 + 录制视频）：
 * {
 *   topic, summary, difficulty,
 *   knowledgePoints: [{ name, brief }],
 *   scenes: [
 *     {
 *       index, title, narration,        // 讲解词（可作配音稿）
 *       duration,                      // 建议秒数
 *       animation: {
 *         type,                        // none | formula | function-plot | geometry | number-line | table | steps
 *         latex,                        // 公式 LaTeX
 *         params: {...},                // 动画参数（函数、几何数据等）
 *         caption                      // 画面字幕
 *       },
 *       boardText                      // 板书要点（逐行显示）
 *     }
 *   ],
 *   boardSummary: [...],
 *   pitfalls: [...]
 * }
 *
 * 设计：AI 只负责「讲什么、怎么讲」；
 *       「怎么动」由 animation.type + params 描述，前端用 KaTeX/Canvas 渲染。
 */
import { callDeepSeekWithTimeout, isDeepSeekAvailable, safeAiCall } from '../aiProviders.js'
import { repairJSON } from '../batch/jsonRepairEngine.js'

const ANIMATION_TYPES = ['none', 'formula', 'function-plot', 'geometry', 'number-line', 'table', 'steps']

const SYSTEM_PROMPT = `你是一名擅长课程动画制作的中学数学教师，为一道题设计"可播放的讲解脚本"。

只输出 JSON，格式如下（不要输出任何其它文字）：
{
  "topic": "本讲主题，10字内",
  "summary": "一句话讲清这道题考什么、怎么解，40字内",
  "difficulty": "基础|中等|较难",
  "knowledgePoints": [{ "name": "知识点名称", "brief": "该知识点一句话说明，30字内" }],
  "scenes": [
    {
      "index": 1,
      "title": "本幕小标题，12字内",
      "narration": "这一幕的口播讲解，60-120字，像老师上课那样自然口语，不要写公式代码",
      "duration": 12,
      "animation": {
        "type": "none|formula|function-plot|geometry|number-line|table|steps",
        "latex": "当 type 为 formula 时，这里放要逐步显示的 LaTeX 公式",
        "params": {},
        "caption": "画面上的一行字幕，20字内"
      },
      "boardText": ["板书第一行", "板书第二行"]
    }
  ],
  "boardSummary": ["整题板书总结要点1", "要点2"],
  "pitfalls": ["学生最容易犯的错误1", "错误2"]
}

动画类型使用规则（务必严格遵守）：
- formula：纯公式推导，用 latex 字段给出会话公式
- function-plot：函数图像，params 需含 {"fn":"x^2-2x+3","xMin":-2,"xMax":4,"points":[[0,3],[1,2],[2,3]],"highlight":"零点"}
- geometry：几何图形，params 需含 {"type":"triangle|rectangle|circle|line","points":[[0,0],[4,0],[2,3]],"labels":["A","B","C"]}
- number-line：数轴，params 需含 {"min":-3,"max":3,"marks":[[0,"O"],[1,"1"]]}
- table：表格，params 需含 {"headers":["步骤","内容"],"rows":[["1","xxx"]]}
- steps：分步演算，params 需含 {"steps":["第一步","第二步"]}
- none：不使用动画，只讲文字

要求：
1. scenes 数量 3-6 幕，总时长控制在 90 秒以内
2. narration 必须是可直接朗读的口播稿，不要出现 LaTeX 代码
3. 每幕的 animation 必须服务于该幕讲解，不要滥用意图
4. 必须包含 pitfalls（易错点），这是老师最需要的内容`

/**
 * 生成讲解脚本
 * @param {{question:string, answer?:string, analysis?:string, subject?:string, grade?:string, style?:string}} input
 * @returns {Promise<object>}
 */
export async function generateExplainScript(input = {}) {
  const {
    question = '',
    answer = '',
    analysis = '',
    subject = '数学',
    grade = '高二',
    style = '课堂讲授',
  } = input

  if (!question || String(question).trim().length < 4) {
    throw new Error('请提供题目内容')
  }

  if (!isDeepSeekAvailable()) {
    throw new Error('AI 服务不可用，无法生成讲解脚本')
  }

  const user = `请为下面这道${subject}题设计讲解脚本。

【题目】
${String(question).slice(0, 2000)}

${answer ? `【标准答案】\n${String(answer).slice(0, 500)}\n` : ''}
${analysis ? `【参考解析】\n${String(analysis).slice(0, 1200)}\n` : ''}
【年级】${grade}
【讲解风格】${style}`

  const res = await safeAiCall('DeepSeek-explain-script', isDeepSeekAvailable, () =>
    callDeepSeekWithTimeout(SYSTEM_PROMPT, user, {
      label: 'Explain-Script',
      temperature: 0.4,
      maxTokens: 4000,
    }),
  )

  if (!res.ok) {
    throw new Error('讲解脚本生成失败：' + String(res.error || 'AI 未返回结果').slice(0, 200))
  }

  let parsed
  try {
    parsed = repairJSON(res.result)
  } catch (e) {
    throw new Error('讲解脚本解析失败：' + (e?.message || '格式异常'))
  }

  const script = normalizeScript(parsed, { subject, grade, question })
  return script
}

/** 归一化 AI 返回，保证结构完整可用 */
function normalizeScript(raw, ctx = {}) {
  const obj = Array.isArray(raw) ? { scenes: raw } : (raw || {})
  const scenes = Array.isArray(obj.scenes) ? obj.scenes : []

  const normScenes = scenes.map((s, i) => {
    const anim = s?.animation && typeof s.animation === 'object' ? s.animation : {}
    let type = String(anim.type || 'none').toLowerCase()
    if (!ANIMATION_TYPES.includes(type)) type = 'none'

    return {
      index: Number(s?.index || i + 1),
      title: String(s?.title || `第 ${i + 1} 步`).slice(0, 40),
      narration: String(s?.narration || '').slice(0, 800),
      duration: Math.max(3, Math.min(60, Number(s?.duration || 12))),
      animation: {
        type,
        latex: String(anim.latex || '').slice(0, 500),
        params: anim.params && typeof anim.params === 'object' ? anim.params : {},
        caption: String(anim.caption || '').slice(0, 60),
      },
      boardText: Array.isArray(s?.boardText) ? s.boardText.map((t) => String(t).slice(0, 120)) : [],
    }
  })

  return {
    topic: String(obj.topic || ctx.subject || '讲解').slice(0, 40),
    summary: String(obj.summary || '').slice(0, 300),
    difficulty: ['基础', '中等', '较难'].includes(obj.difficulty) ? obj.difficulty : '中等',
    knowledgePoints: (Array.isArray(obj.knowledgePoints) ? obj.knowledgePoints : [])
      .slice(0, 8)
      .map((k) => ({
        name: String(k?.name || '').slice(0, 60),
        brief: String(k?.brief || '').slice(0, 200),
      }))
      .filter((k) => k.name),
    scenes: normScenes,
    boardSummary: (Array.isArray(obj.boardSummary) ? obj.boardSummary : [])
      .map((t) => String(t).slice(0, 160)),
    pitfalls: (Array.isArray(obj.pitfalls) ? obj.pitfalls : [])
      .map((t) => String(t).slice(0, 200))
      .filter(Boolean),
  }
}
