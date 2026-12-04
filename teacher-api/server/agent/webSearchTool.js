/**
 * webSearchTool.js —— 智能体外部抓取能力
 * ------------------------------------------------------------------
 * 当解析/绘图遇到超纲或无法解析的题，智能体可自主发起搜索：
 *   「这道题的标准配图是什么样的」「这类题的辅助线怎么画」
 * 抓到外部资料后用大模型做 RAG 清洗，只提炼「关键几何约束 / 解题思路」，
 * 加入任务上下文再重试。
 *
 * 说明：生产服务器 DuckDuckGo 不可达、Bing 可达（实测 200），故走 Bing HTML。
 */
import { callText } from '../student/aiProvider.js'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'

function stripTags(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 搜索（Bing HTML）
 * @param {string} query
 * @param {number} limit
 * @returns {Promise<Array<{title:string,snippet:string,url:string}>>}
 */
export async function webSearch(query, limit = 5) {
  const q = String(query || '').trim()
  if (!q) return []
  const url = `https://cn.bing.com/search?q=${encodeURIComponent(q)}&count=${Math.min(10, limit)}&setlang=zh-CN`
  try {
    const r = await fetch(url, {
      headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
      signal: AbortSignal.timeout(15000),
    })
    if (!r.ok) return []
    const html = await r.text()
    const items = []
    // Bing 结果块：<li class="b_algo"> ... <h2><a href="...">title</a></h2> ... <p>snippet</p>
    const blockRe = /<li class="b_algo"[\s\S]*?<\/li>/g
    let m
    while ((m = blockRe.exec(html)) && items.length < limit) {
      const block = m[0]
      const a = block.match(/<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i)
      if (!a) continue
      const snippet = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i)
      const item = {
        title: stripTags(a[2]).slice(0, 120),
        url: a[1],
        snippet: stripTags(snippet ? snippet[1] : '').slice(0, 300),
      }
      if (item.title) items.push(item)
    }
    return items
  } catch { return [] }
}

/**
 * RAG 清洗：把外部资料提炼成可直接用于重试的「几何约束 / 解题要点」
 * @param {{query:string, results:Array, subject?:string, grade?:string}} input
 * @returns {Promise<{insight:string, constraints:object|null, sources:string[]}>}
 */
export async function ragExtract({ query, results = [], subject = '数学', grade = '高中' }) {
  const material = results.map((r, i) => `[${i + 1}] ${r.title}\n${r.snippet}\n${r.url}`).join('\n\n')
  if (!material.trim()) return { insight: '', constraints: null, sources: [] }

  const system = `你是${subject}教研专家。阅读检索到的资料，只提炼与当前问题直接相关的「关键几何结构 / 辅助线画法 / 解题约束」。
严格输出 JSON，不要 markdown：
{"insight":"不超过 120 字的关键结论（讲清图形结构与辅助线）","constraints":{"vertices":{"A":[x,y,z]},"hinge":["A","C"],"moving_points":["D"],"faces":{"fixed":[["A","B","C"]],"moving":[["A","C","D"]]}}}
若资料不足以给出坐标约束，constraints 输出 null；禁止编造坐标。`
  const user = `【当前问题】${query}\n\n【检索资料】\n${material.slice(0, 4000)}`
  try {
    const resp = await callText(system, user, { temperature: 0.2, maxTokens: 600, cacheBypass: true, sessionId: `rag-${Date.now()}`, label: 'web-rag' })
    const text = String(resp?.content || resp)
    const a = text.indexOf('{'); const b = text.lastIndexOf('}')
    const j = a >= 0 && b > a ? JSON.parse(text.slice(a, b + 1)) : {}
    return {
      insight: String(j.insight || '').slice(0, 300),
      constraints: j.constraints && typeof j.constraints === 'object' ? j.constraints : null,
      sources: results.map((r) => r.url).slice(0, 5),
    }
  } catch {
    return { insight: '', constraints: null, sources: results.map((r) => r.url).slice(0, 5) }
  }
}

export default { webSearch, ragExtract }
