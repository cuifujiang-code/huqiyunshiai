/**
 * 本地复现：总分误杀 → 修复验证
 * 场景：判分引擎算出总分30/满分108/得分率28%，AI 正文写"得分为30分"而非"总分 30"，
 *       旧校验报"总分缺失"→整篇降级为纯表格。验证修复后完整输出一至六部分。
 */
import { injectAuthoritativeScoreLine, validateAgainstStructure } from '../server/student/paperDeepReport.js'
// 与 paperDeepReport.js 中 SINGLE_SECTIONS 一致（源码未导出，此处内联用于验收）
const SINGLE_SECTIONS = [
  { key: '一、总评', patterns: [/一、\s*总评/, /1[.．]\s*总评/] },
  { key: '二、整卷逐题诊断', patterns: [/二、\s*整卷逐题诊断/, /2[.．]\s*客观题/] },
  { key: '三、错因归因分析', patterns: [/三、\s*错因归因分析/] },
  { key: '四、分模块能力诊断', patterns: [/四、\s*分模块能力诊断/] },
  { key: '五、核心问题诊断', patterns: [/五、\s*核心问题诊断/] },
  { key: '六、分层提升计划', patterns: [/六、\s*分层提升计划/, /分层提升计划/] },
]

// 触发误杀的那份试卷（按用户描述重构：总分30/满分108/得分率28%）
const paper = {
  examName: '高三数学期末模拟卷（误拦截复现）',
  summary: { totalScore: 30, fullScore: 108, rate: 0.28, wrongCount: 12, needConfirmCount: 0 },
  rows: [
    { no: 1, qtype: '单选题', score: 0, fullScore: 5 },
    { no: 2, qtype: '单选题', score: 5, fullScore: 5 },
    { no: 3, qtype: '填空题', score: 0, fullScore: 5 },
  ],
}

// 模拟大模型生成的正文：写"得分为30分"（触发旧护栏误杀的写法），六部分齐全
const aiText = `## 一、总评：本次考试表现概述
本次考试得分为30分，满分108分，得分率28%。整体基础薄弱，选填失分集中。

## 二、整卷逐题诊断
| 题号 | 题型 | 满分 | 得分 |
|---|---|---|---|
| 1 | 单选题 | 5 | 0 |
| 2 | 单选题 | 5 | 5 |

## 三、错因归因分析
第1题概念不清，第3题运算薄弱，详见逐题证据。

## 四、分模块能力诊断
函数与导数模块失分较多，三角模块相对稳健。

## 五、核心问题诊断
核心问题是基础概念掌握不牢，计算准确率偏低。

## 六、分层提升计划
第一层：回归教材例题；第二层：专题变式训练；第三层：限时综合卷。`

console.log('═'.repeat(60))
console.log('【修复前】旧校验（只认"总分 X"）复现误杀：')
const oldTotalMatches = [...aiText.matchAll(/总\s*分\s*[\*：:_]{0,4}\s*[\*]{0,2}\s*(\d+(?:\.\d+)?)/g)]
console.log(`  旧正则匹配到 ${oldTotalMatches.length} 处 → ${oldTotalMatches.length ? '通过' : '报「总分缺失」→ 整篇降级'}`)

console.log('\n【修复后】后端注入权威分数行 + 增强校验：')
const injected = injectAuthoritativeScoreLine(aiText, paper)
console.log('  注入的权威行：' + injected.split('\n')[0])
const check = validateAgainstStructure(injected, paper)
console.log('  校验结果：' + JSON.stringify(check))

// 检查六部分小节齐全
const missing = SINGLE_SECTIONS.filter(sec => !sec.patterns.some(re => re.test(injected))).map(s => s.key)
console.log('  缺失小节：' + (missing.length ? missing.join('、') : '无（一至六部分完整）'))

const pass = check.ok && missing.length === 0 && injected.startsWith('> 本次考试：总分 30 / 满分 108 / 得分率 28%')
console.log(`\n${pass ? '✅ 修复成功：完整输出深度报告，不再弹红框、不再降级' : '❌ 修复失败'}`)
if (!pass) process.exitCode = 1

// 额外边界：AI 写错总分也不误杀
const aiWrong = aiText.replace('得分为30分', '得分为28分')
const injected2 = injectAuthoritativeScoreLine(aiWrong, paper)
console.log('  边界测试（AI误写28分）：' + JSON.stringify(validateAgainstStructure(injected2, paper)))
