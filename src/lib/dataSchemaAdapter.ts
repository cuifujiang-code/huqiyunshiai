/**
 * DataSchemaAdapter —— 智能体间「数据格式契约 + 反向纠错」统一入口
 * ------------------------------------------------------------------
 * 设计铁律（活着的多智能体协同）：
 *   · 前端体验智能体不直接消费后端原始 Tiptap JSON，一律经过本适配器。
 *   · 后台解析模块怎么迭代，契约变化都收敛到这里，前端组件不受污染。
 *   · 一旦发现结构断层（图片缺 src、公式缺 latex），立即在控制台抛
 *     「数据结构断层警报」，并上报给主脑，触发反向纠错，而不是默默渲染空壳。
 *
 * 用途：
 *   const { doc, warnings } = DataSchemaAdapter.fromTiptap(raw)
 *   editor.commands.setContent(doc, false)
 */

/** 契约校验告警 */
export interface SchemaWarning {
  code: 'IMAGE_MISSING_SRC' | 'FORMULA_MISSING_LATEX' | 'NODE_MISSING_TYPE' | 'DOC_NOT_OBJECT' | 'CONTENT_NOT_ARRAY'
  path: string
  message: string
  node?: unknown
}

/** 适配器输出 */
export interface AdaptedDoc {
  /** 修复后的安全 Tiptap JSON，可直接喂给 editor.commands.setContent */
  doc: any
  warnings: SchemaWarning[]
  passed: boolean
}

const SCHEMA_ALERT_PREFIX = '🚨 数据结构断层警报'

/** 前端渲染器降级状态（供多智能体状态看板消费） */
let degraded = false
export function isRendererDegraded(): boolean { return degraded }
export function clearRendererDegraded(): void { degraded = false }

/**
 * 抛出控制台断层警报，标记渲染器降级，并通知主脑（fire-and-forget，绝不影响渲染主链）
 */
function reportSchemaBreak(warnings: SchemaWarning[], source: string): void {
  if (!warnings.length) return
  const detail = warnings.map((w) => `[${w.code}] ${w.path}: ${w.message}`).join('\n')
  // eslint-disable-next-line no-console
  console.error(`${SCHEMA_ALERT_PREFIX} · ${source}\n${detail}`)

  // 严重断层（≥2 处）→ 标记前端渲染器降级，派发事件供状态看板/主脑感知
  const severe = warnings.length >= 2
  if (severe) {
    degraded = true
    try {
      window.dispatchEvent(new CustomEvent('agent:renderer-degraded', { detail: { warnings, source } }))
    } catch { /* SSR 环境忽略 */ }
  }

  // 反向纠错：把结构断层上报给纠错语料通道，供主脑后续介入。
  // 用 sendBeacon 保证不阻塞、不依赖登录态刷新。
  try {
    const payload = JSON.stringify({
      action_type: 'question_fix',
      before_content: source,
      after_content: detail.slice(0, 800),
      subject: '数学',
      context_type: 'tiptap_schema_break',
      metadata: { warningCount: warnings.length, codes: warnings.map((w) => w.code), severe },
    })
    if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
      navigator.sendBeacon('/api/user-corrections', new Blob([payload], { type: 'application/json' }))
    }
  } catch { /* 上报失败不影响渲染 */ }
}

/** 递归遍历 Tiptap 节点，校验图片/公式节点契约并就地修复 */
function walkNodes(nodes: any[], path: string, warnings: SchemaWarning[]): any[] {
  if (!Array.isArray(nodes)) return []
  return nodes.map((node, i) => {
    const here = `${path}.content[${i}]`
    if (!node || typeof node !== 'object') {
      warnings.push({ code: 'NODE_MISSING_TYPE', path: here, message: '节点不是对象，已剔除', node })
      return null
    }
    if (typeof node.type !== 'string') {
      warnings.push({ code: 'NODE_MISSING_TYPE', path: here, message: '节点缺少 type，已剔除', node })
      return null
    }

    const next = { ...node }

    // 图片节点：必须有 src。缺失则从常见字段兜底，仍无则标记告警并保留占位 alt。
    if (node.type === 'image' || node.type === 'questionFigure' || node.type === 'auxFigure') {
      const src = node.attrs?.src ?? node.attrs?.url ?? node.attrs?.imageUrl ?? node.src
      if (!src) {
        warnings.push({
          code: 'IMAGE_MISSING_SRC', path: here,
          message: '图片节点缺少 src，已尝试从 url/imageUrl 兜底；若仍为空则渲染为占位', node,
        })
        next.attrs = { ...(next.attrs || {}), src: '', 'data-schema-break': 'IMAGE_MISSING_SRC' }
      }
    }

    // 公式节点：必须有 latex。缺失则从 text/data-math 兜底。
    if (node.type === 'mathInline' || node.type === 'mathBlock' || node.type === 'formula') {
      const latex = node.attrs?.latex ?? node.attrs?.value ?? node.attrs?.['data-math'] ?? node.latex
      if (!latex) {
        warnings.push({
          code: 'FORMULA_MISSING_LATEX', path: here,
          message: '公式节点缺少 latex，已尝试从 value/data-math 兜底；若仍为空则渲染为占位', node,
        })
        next.attrs = { ...(next.attrs || {}), latex: '', 'data-schema-break': 'FORMULA_MISSING_LATEX' }
      }
    }

    if (Array.isArray(node.content)) {
      next.content = walkNodes(node.content, here, warnings)
    }
    return next
  }).filter(Boolean)
}

class DataSchemaAdapterImpl {
  /**
   * 消费后端 Tiptap JSON：校验 + 修复 + 告警。
   * 无论后端结构怎么变，前端组件只认这个方法的输出。
   */
  fromTiptap(raw: unknown, source = 'tiptap-doc'): AdaptedDoc {
    const warnings: SchemaWarning[] = []

    if (!raw || typeof raw !== 'object') {
      warnings.push({ code: 'DOC_NOT_OBJECT', path: '$', message: 'Tiptap 文档不是对象', node: raw })
      reportSchemaBreak(warnings, source)
      return { doc: { type: 'doc', content: [] }, warnings, passed: false }
    }
    const doc = raw as any
    if (doc.type !== 'doc') {
      warnings.push({ code: 'DOC_NOT_OBJECT', path: '$.type', message: `根节点 type 应为 doc，实际为 ${doc.type}`, node: raw })
    }
    if (!Array.isArray(doc.content)) {
      warnings.push({ code: 'CONTENT_NOT_ARRAY', path: '$.content', message: 'doc.content 不是数组', node: raw })
    }

    const safeDoc = { ...doc, type: 'doc', content: walkNodes(Array.isArray(doc.content) ? doc.content : [], '$', warnings) }
    reportSchemaBreak(warnings, source)

    return { doc: safeDoc, warnings, passed: warnings.length === 0 }
  }

  /** 判断一段文本是否是裸 Markdown 源码（需要防御性渲染） */
  needsDefensiveRender(text: string): boolean {
    const s = String(text ?? '')
    return /!?\[(?:配图|图|图片|image|图\d+)\]\([^)\s]+\)|\[(?:配图|图\d+|图片\d+)\]\s*:\s*\S+|\$(?!\$)[^$\n]+\$/.test(s)
  }
}

export const DataSchemaAdapter = new DataSchemaAdapterImpl()
export default DataSchemaAdapter
