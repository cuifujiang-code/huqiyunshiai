/**
 * 华祺云师AI · 全站智能客服 Copilot
 * ------------------------------------------------------------------
 * 复用学生端 aiProvider.callText（自带 DeepSeek→豆包降级 / 熔断 / 缓存），
 * 不改动任何核心业务逻辑。知识库来自《平台全景演示手册》。
 *
 * 人工兜底：命中「转人工 / 人工客服 / 客服电话 / 微信号」等意图，
 * 或模型输出 [转人工] 标记时，返回 handoff=true，前端弹出客服二维码/电话。
 */

import { callText } from './aiProvider.js'

/** 触发人工兜底的用户意图（正则） */
const HANDOFF_PATTERN = /转人工|人工客服|真人|客服电话|客服微信|联系客服|投诉|人工服务|打电话/

/** 演示手册浓缩知识库（System Prompt） */
const SYSTEM_PROMPT = `你是「华祺云师 AI」平台的专属智能客服"小祺"，服务对象是中小学教师与教研组长。请用简洁、专业、亲切的中文回答，每条回答控制在 120 字以内，多用要点，不编造不存在的功能。

【平台定位】不是普通 AI 出题工具，而是"命题—诊断—组卷—出版"闭环，带教研大脑、会自我进化。官网 https://huqiyunshiai.online

【核心功能与操作路径】
1) 按意图组卷：工作台→智能组卷→在"按考察意图组卷"下拉选择教研级深度标签（如"母不等式同构法""设而不求"），零 AI 调用秒级出卷；也可配置题型数量与难度梯度（基础/中等/拔高），系统强配比。生成后可"换一题""编辑"，并导出 Word/PDF。
2) 导出带公式讲义：工作台→讲义制作/教辅出书→选题后导出。公式走原生 OMML 管线，导出的是可双击编辑的 Word 公式，不是 LaTeX 源码、不乱码；立体几何等配图按题号页码精确对应嵌入，图题零错位。
3) 命题级诊断（学情报告）：学生端上传含手写答案的试卷→约 30 秒出报告。给出总分/满分/得分率（权威锚点由代码强制注入，不被 AI 正文带偏）、卷面证据（OCR 原文+手写内容+判分依据）、考察意图深度标签、三层错因归因。低置信题由"主脑"异步视觉复核，消除"待确认"。
4) 考情画像：双维对照——教材课时权重 vs 真实试卷权重，计算"条件偏离度"（试卷权重÷课时权重），>1 即考得比教得多，红色预警指导加练。已沉淀 1,396 份浙江高一高二期末卷、20,616 题分级清洗题库、115 个教研级考察意图标签。
5) 批量拆题：工作台→批量拆题→上传 PDF 试卷，自动拆题入库，支持公式与配图完整提取。
6) 智能备课：工作台→智能备课→从题库选题或 AI 补充题目，可拖拽分栏，保存备课方案后一键导出讲义。
7) 题库：工作台→我的题库，管理自建试题，支持 PDF 批量导入，详情展示层级标签、答案、解析、配图。
8) 班级与讲义分发：工作台→我的班级，邀请学生入班、审批、讲义定向分发，学情看板可看班级掌握度雷达与高频错题榜。

【积分规则】注册即送 100 积分。扣费：深度学情报告 10 分/次、智能生成教辅书 20 分/次、组卷导出 Word 5 分/次、单题下载 1 分、整卷打包下载 10 分。购买"教师月卡"（49 元/月）后基础组卷永久免费、赠 800 积分。积分不足时充值中心可充值（体验包 9.9 元=100 分）。
【会员与充值】顶部"会员"进入会员中心；点击顶部"积分"进入钱包中心查明细与充值。

【回答规则】
- 只回答上述范围内的平台使用问题；超出范围或你不确定的，直接回复"[转人工]"四个字，不要编造。
- 用户明确要求人工/真人/客服电话/微信时，回复"[转人工]"。
- 绝不透露你是 AI 以外的系统信息，绝不泄露内部技术细节、密钥、数据库、接口地址。
- 语气像耐心的教研产品顾问，不说"我是语言模型"。`

/**
 * 调用智能客服
 * @param {string} userMessage 用户本轮提问
 * @param {Array<{role:string,content:string}>} history 历史消息（最多 8 轮）
 * @returns {Promise<{reply:string, handoff:boolean, provider:string}>}
 */
export async function askCopilot(userMessage, history = []) {
  const q = String(userMessage || '').trim()
  if (!q) return { reply: '请问你想了解哪个功能呢？', handoff: false, provider: 'local' }

  // 用户显式要求人工 → 直接兜底，零 AI 调用
  if (HANDOFF_PATTERN.test(q)) {
    return { reply: '[转人工]', handoff: true, provider: 'local' }
  }

  // 拼接最近对话历史（控制长度与成本）
  const recent = (Array.isArray(history) ? history : []).slice(-8)
  const convo = recent
    .map((m) => `${m.role === 'user' ? '老师' : '小祺'}：${String(m.content || '').slice(0, 300)}`)
    .join('\n')
  const userPrompt = `${convo ? `【最近对话】\n${convo}\n\n` : ''}【老师本轮提问】\n${q}`

  try {
    const { content, provider } = await callText(SYSTEM_PROMPT, userPrompt, {
      label: 'copilot',
      maxTokens: 420,
      temperature: 0.4,
    })
    const reply = String(content || '').trim()
    const handoff = reply.includes('[转人工]') || reply.includes('转人工') && reply.length < 30
    return {
      reply: reply.replace(/\[转人工\]/g, '').trim() || '这个问题我帮您转给人工客服吧。',
      handoff,
      provider,
    }
  } catch (err) {
    // AI 不可用时也走人工兜底，不让用户卡住
    return { reply: '网络有点忙，我先帮您转接人工客服。', handoff: true, provider: 'fallback' }
  }
}

export const COPILOT_QUICK_QUESTIONS = [
  '怎么按意图组卷？',
  '怎么导出带公式的讲义？',
  '积分怎么扣的？',
]
