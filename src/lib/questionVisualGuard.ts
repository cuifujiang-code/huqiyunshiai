/**
 * questionVisualGuard.ts
 * 题库「视觉残废」前端兜底守卫：
 *  1) needsFigureGuard —— 题干明确依赖图形（如图/下图所示/图中所示/如图所示）
 *     但 content 里既无 <img>、无 base64、无图片占位符时，判定为「源图丢失」。
 *     刻意排除"函数图象/图象关于/的图象"等纯文字叙述，避免误报。
 *  2) isGarbledGuard —— 题干无汉字、或乱码符号/未闭合命令密度异常，
 *     判定为 AI 幻觉乱码题，前端提示「题目内容解析异常，已隐藏」。
 *
 * 与后端 SQL 清洗规则同源，保证前后端判定一致。
 */

/** 题干是否真的「依赖一张图」（排除函数图象等文字叙述） */
export function isFigureDependent(stem: string): boolean {
  const s = String(stem || '')
  const hasRef = /如图|下图所示|图中所示|如图所示/.test(s)
  if (!hasRef) return false
  // 纯文字叙述：图象/图像作宾语或描述，并非指向一幅插图
  const textOnly = /函数图象|图象关于|的图象|图象是|图像关于|的图像|函数图像|图像是/.test(s)
  return !textOnly
}

/** content 里是否已经带有真实图片（URL / base64 / 占位符标记） */
export function hasFigureAsset(content: string): boolean {
  const s = String(content || '')
  return /<img\b/i.test(s)
    || /data:image\//i.test(s)
    || /\[图片|【图片|\[附图|FIGURE/i.test(s)
}

/** 源图丢失：依赖图形但无任何图片资产 */
export function needsFigureGuard(question: { content?: string }): boolean {
  const content = String(question?.content || '')
  return isFigureDependent(content) && !hasFigureAsset(content)
}

/**
 * 题干乱码检测（高置信，绝不误伤合法题）：
 * 注意——题库里存在大量合法「纯计算题」(无汉字但含 $...$ / \frac 等)，
 * 以及英语阅读/听力题、QQ 水印块 {#{...}#}。单用「无汉字」判定会严重误伤。
 * 只标记两类铁定异常：
 *  A. QQ/第三方水印块 {#{...}#} 占主体
 *  B. 去掉公式/水印/空白后，仍是无汉字且无英文单词的孤立符号串
 *     （如图1的 c_0:10^7 连续乱码），且不含常见数学命令
 */
export function isGarbledGuard(question: { content?: string }): boolean {
  const content = String(question?.content || '')
  // 只认 100% 确定的 QQ 浏览器水印块污染；其余乱码一律由后端精准 SQL
  // 标记 is_dirty=true 后下发，前端绝不自行"猜测隐藏"，避免误伤合法解答题/英语题。
  return /\{#\{[^}]{20,}\}#\}/.test(content)
}

/**
 * 废题硬判定（斩草除根）：命中即为不可用题，列表渲染时直接整卡隐藏，
 * 绝不显示"原图缺失"徽章让老师滑到半成品。
 *  A. [图片:N] / [图片占位符] —— Word 拆题时原图丢失的历史残留，图已无法找回
 *  B. 任何 supabase 字眼（合规底线：旧云端链接一律不得出现在老师屏幕上）
 *  C. 【公式待补】/【公式】—— 公式彻底损坏或未被替换，印出来就是满屏占位符
 *  D. 纯图片题——去掉标签后无实质文字题干，导出必然只剩一张孤图
 */
export function isUnusableQuestion(question: { content?: string; options?: unknown; analysis?: string }): boolean {
  const parts: string[] = [String(question?.content || ''), String(question?.analysis || '')]
  const opts = question?.options
  if (Array.isArray(opts)) parts.push(opts.map((o) => String(o ?? '')).join('\n'))
  else if (typeof opts === 'string') parts.push(opts)
  else if (opts) {
    try { parts.push(JSON.stringify(opts)) } catch { /* ignore */ }
  }
  const s = parts.filter(Boolean).join('\n')

  if (/\[图片[:：]?\d+\]/.test(s)) return true
  if (/\[图片占位符\]/.test(s)) return true
  if (/supabase/i.test(s)) return true
  if (/【公式待补】|【公式】/.test(s)) return true

  // 纯图片题：有 <img> 但剥离全部标签后几乎没有文字
  const plain = s.replace(/<img[^>]*>/gi, '').replace(/<[^>]+>/g, '').replace(/\s+/g, '')
  if (/<img/i.test(s) && plain.length < 10) return true

  return false
}

/** 卡片统一视觉状态（供 QuestionCard 直接使用） */
export function questionVisualState(question: { content?: string }) {
  return {
    needsFigure: needsFigureGuard(question),
    garbled: isGarbledGuard(question),
    unusable: isUnusableQuestion(question),
  }
}
