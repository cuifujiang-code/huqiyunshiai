/**
 * 选择题选项处理工具
 *
 * 背景：题库里的 options 字段有两种来源，格式不一致：
 *   1) 导入的试卷题：["A. 简单离子半径:$\\text{O}^{2-} > ...", "B. ...", ...]  ← 自带 "A. " 前缀
 *   2) 手工录入的题：["$\\frac{1}{2}$", "$\\frac{1}{3}$", ...]                ← 不带前缀
 *
 * 前端原本无条件在选项前加 "A. "，导致来源1的题渲染成
 * "A. A. 简单离子半径..."（重复排布）。
 * 这里统一处理：检测自带前缀则不重复添加。
 */

/** 选项字母表 */
export const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']

/**
 * 检测选项文本是否自带 "A." / "A、" / "A)" / "（A）" 之类前缀。
 * 只在开头匹配，且后面必须跟空白或正文中常见分隔，避免把 "A、B 联" 误判。
 *
 * 兼容全角标点：试卷导入的选项常用 "A．"（全角句点）。
 */
export function hasOptionPrefix(text: string): boolean {
  if (!text) return false
  const t = text.trimStart()
  // 字母 + （全/半角）分隔符
  const m = t.match(/^([A-Ha-h])\s*[.．、,，)）:：]\s*/)
  return !!m
}

/**
 * 去掉选项自带的字母前缀，返回 { letter, body }
 * body 保留原始内容（去掉前缀后的部分）
 */
export function splitOptionPrefix(text: string): { letter: string | null; body: string } {
  const raw = String(text ?? '')
  const t = raw.trimStart()
  const m = t.match(/^([A-Ha-h])\s*[.．、,，)）:：]\s*/)
  if (!m) return { letter: null, body: raw }
  // 必须把匹配到的前缀整段切掉：历史实现用 raw.slice(m.index)（m.index 恒为 0），
  // 导致 body 仍带 "A. "，渲染层再画一次字母 → 线上出现 "A. A. xxx"。
  return { letter: m[1].toUpperCase(), body: raw.slice(m.index + m[0].length) }
}

/**
 * 渲染选项时用的展示对象
 *   displayLetter —— 要显示的字母（自带前缀时用数据里的，否则按序号）
 *   body         —— 要渲染的正文（不含字母前缀）
 */
export function normalizeOption(
  text: string,
  index: number,
): { displayLetter: string; body: string } {
  const { letter, body } = splitOptionPrefix(text)
  return {
    displayLetter: letter ?? OPTION_LETTERS[index] ?? `${index + 1}`,
    body: body.trim() || String(text ?? '').trim(),
  }
}

/**
 * 判断一道选择题是单选还是多选。
 *
 * 依据优先级：
 *   1) 明确的 question_type（'单选题' / '多选题'）
 *   2) 答案字符串：单个字母 → 单选；多个字母（如 "ABD"、"A,B"）→ 多选
 *   3) 兜底：单选
 */
export function detectChoiceKind(
  questionType: string | undefined | null,
  answer: string | undefined | null,
): 'single' | 'multiple' {
  const qt = String(questionType ?? '').trim()
  if (qt === '多选题' || qt === '多项选择题' || qt === '不定项选择题') return 'multiple'
  if (qt === '单选题') return 'single'

  const a = String(answer ?? '').trim()
  // 答案可能是 "B" / "ABD" / "A,B" / "ABD。" / 带解析前缀
  const letters = a.match(/[A-H]/g)
  if (letters && letters.length) {
    return letters.length > 1 ? 'multiple' : 'single'
  }
  return 'single'
}

/** 用于展示的题型名 */
export function choiceKindLabel(kind: 'single' | 'multiple'): string {
  return kind === 'multiple' ? '多选题' : '单选题'
}
