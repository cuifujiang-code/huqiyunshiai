/**
 * src/components/paperTools/ExplainAnimationView.tsx —— 讲解动画渲染
 *
 * 用 Canvas 绘制图形动画（函数图像 / 几何 / 数轴 / 表格 / 分步），
 * 公式用 KaTeX 渲染（MathRenderer）。
 * 支持「播放」——按 duration 逐幕推进，并提供进度回调供视频录制使用。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import MathRenderer from '../common/MathRenderer'
import type { ExplainAnimation, ExplainScene } from '../../lib/paperTools'

interface Props {
  scene: ExplainScene
  width?: number
  height?: number
  /** 0~1 的播放进度（受控模式，用于录制时精确控制） */
  progress?: number
  showCaption?: boolean
}

const COLORS = {
  bg: '#F5F7FA',
  grid: 'rgba(148, 163, 184, 0.16)',
  axis: 'rgba(203, 213, 225, 0.55)',
  curve: '#38bdf8',
  fill: 'rgba(56, 189, 248, 0.18)',
  accent: '#D97706',
  point: '#f472b6',
  text: '#E5E6EB',
  sub: '#4E5969',
}

/** 安全求值（仅支持常见的初等函数表达式） */
function evalFn(expr: string, x: number): number | null {
  try {
    let e = String(expr || '')
      .replace(/\^/g, '**')
      .replace(/\bsin\b/g, 'Math.sin')
      .replace(/\bcos\b/g, 'Math.cos')
      .replace(/\btan\b/g, 'Math.tan')
      .replace(/\bln\b/g, 'Math.log')
      .replace(/\bsqrt\b/g, 'Math.sqrt')
      .replace(/\babs\b/g, 'Math.abs')
      .replace(/\bpi\b/g, 'Math.PI')
      .replace(/(\d)\s*\(/g, '$1*(')
    // ★ 代码注入防护：只放行算术表达式允许的字符，杜绝函数调用/属性链/分号等注入
    if (!/^[0-9x+\-*/().\s]+$/.test(e) || e.length > 300) return null
    // eslint-disable-next-line no-new-func
    const f = new Function('x', `return (${e})`)
    const v = f(x)
    return typeof v === 'number' && Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

export default function ExplainAnimationView({
  scene,
  width = 640,
  height = 360,
  progress,
  showCaption = true,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const [internalProgress, setInternalProgress] = useState(0)

  const anim = scene?.animation || ({ type: 'none' } as ExplainAnimation)
  const params = (anim.params || {}) as Record<string, any>

  const draw = useCallback(
    (p: number) => {
      const cv = canvasRef.current
      if (!cv) return
      const ctx = cv.getContext('2d')
      if (!ctx) return
      const W = cv.width
      const H = cv.height

      ctx.fillStyle = COLORS.bg
      ctx.fillRect(0, 0, W, H)

      const type = anim.type

      if (type === 'function-plot') {
        drawFunctionPlot(ctx, W, H, params, p)
      } else if (type === 'geometry') {
        drawGeometry(ctx, W, H, params, p)
      } else if (type === 'number-line') {
        drawNumberLine(ctx, W, H, params, p)
      } else if (type === 'table') {
        drawTable(ctx, W, H, params, p)
      } else if (type === 'steps') {
        drawSteps(ctx, W, H, params, p)
      } else {
        // 无动画：画一个简单的板书框
        ctx.strokeStyle = COLORS.axis
        ctx.lineWidth = 1
        ctx.strokeRect(24, 24, W - 48, H - 48)
      }

      if (type === 'formula' && anim.latex) {
        // 公式动画：用进度控制透明度，模拟"逐步写出"
        ctx.save()
        ctx.globalAlpha = 0.15 + 0.85 * Math.min(1, p * 1.6)
        ctx.fillStyle = COLORS.text
        ctx.font = '600 30px "Times New Roman", serif'
        ctx.textAlign = 'center'
        ctx.fillText(stripLatex(anim.latex), W / 2, H / 2 + 10)
        ctx.restore()
      }
    },
    [anim.type, anim.latex, params],
  )

  // 受控进度（录制模式）
  useEffect(() => {
    if (typeof progress === 'number') {
      draw(Math.max(0, Math.min(1, progress)))
    }
  }, [progress, draw])

  // 自动播放
  useEffect(() => {
    if (typeof progress === 'number') return
    const dur = Math.max(2, scene?.duration || 8) * 1000
    const t0 = performance.now()
    const tick = () => {
      const el = (performance.now() - t0) / dur
      const p = Math.min(1, el)
      setInternalProgress(p)
      draw(p)
      if (p < 1) rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
    }
  }, [scene, draw, progress])

  return (
    <div className="space-y-2">
      <div className="relative overflow-hidden rounded-xl border border-[#E5E6EB]" style={{ width, height }}>
        <canvas ref={canvasRef} width={width} height={height} className="block" />
        {anim.type === 'formula' && anim.latex && (
          <div className="pointer-events-none absolute inset-x-0 top-4 flex justify-center px-4">
            <div
              className="rounded-lg bg-white/80 px-4 py-2 text-lg text-[#1D2129]"
              style={{ opacity: 0.2 + 0.8 * Math.min(1, (progress ?? internalProgress) * 1.6) }}
            >
              <MathRenderer text={`$${anim.latex}$`} displayMode />
            </div>
          </div>
        )}
        {showCaption && anim.caption && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-4">
            <span className="rounded-full bg-white/85 px-3 py-1 text-sm text-[#0A9FCF]">
              {anim.caption}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}

/** 从 LaTeX 里抽出可读的纯文本（Canvas 不能直接画 LaTeX） */
function stripLatex(latex: string): string {
  return String(latex || '')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1)/($2)')
    .replace(/\\sqrt\{([^}]*)\}/g, '√($1)')
    .replace(/\\times/g, '×')
    .replace(/\\div/g, '÷')
    .replace(/\\pm/g, '±')
    .replace(/\\leq/g, '≤')
    .replace(/\\geq/g, '≥')
    .replace(/\\neq/g, '≠')
    .replace(/\\left|\\right/g, '')
    .replace(/[{}]/g, '')
    .replace(/\^/g, '^')
    .replace(/_\{([^}]*)\}/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

// ---------------------------------------------------------------- 各类型绘制

function drawFunctionPlot(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  params: Record<string, any>,
  p: number,
) {
  const fn = String(params.fn || 'x^2')
  const xMin = Number(params.xMin ?? -3)
  const xMax = Number(params.xMax ?? 3)
  const yMin = Number(params.yMin ?? -4)
  const yMax = Number(params.yMax ?? 4)
  const pad = 36

  const sx = (x: number) => pad + ((x - xMin) / (xMax - xMin)) * (W - pad * 2)
  const sy = (y: number) => H - pad - ((y - yMin) / (yMax - yMin)) * (H - pad * 2)

  // 网格
  ctx.strokeStyle = COLORS.grid
  ctx.lineWidth = 1
  for (let x = Math.ceil(xMin); x <= xMax; x++) {
    ctx.beginPath()
    ctx.moveTo(sx(x), pad)
    ctx.lineTo(sx(x), H - pad)
    ctx.stroke()
  }
  for (let y = Math.ceil(yMin); y <= yMax; y++) {
    ctx.beginPath()
    ctx.moveTo(pad, sy(y))
    ctx.lineTo(W - pad, sy(y))
    ctx.stroke()
  }
  // 坐标轴
  ctx.strokeStyle = COLORS.axis
  ctx.lineWidth = 1.6
  ctx.beginPath()
  if (yMin <= 0 && yMax >= 0) {
    ctx.moveTo(pad, sy(0))
    ctx.lineTo(W - pad, sy(0))
  }
  if (xMin <= 0 && xMax >= 0) {
    ctx.moveTo(sx(0), pad)
    ctx.lineTo(sx(0), H - pad)
  }
  ctx.stroke()

  // 曲线（按进度绘制）
  const steps = 400
  const upto = Math.max(2, Math.floor(steps * p))
  ctx.strokeStyle = COLORS.curve
  ctx.lineWidth = 2.6
  ctx.beginPath()
  let started = false
  for (let i = 0; i <= upto; i++) {
    const x = xMin + ((xMax - xMin) * i) / steps
    const y = evalFn(fn, x)
    if (y === null || y < yMin - 50 || y > yMax + 50) {
      started = false
      continue
    }
    const px = sx(x)
    const py = sy(y)
    if (!started) {
      ctx.moveTo(px, py)
      started = true
    } else {
      ctx.lineTo(px, py)
    }
  }
  ctx.stroke()

  // 标注点
  const points = Array.isArray(params.points) ? params.points : []
  ctx.fillStyle = COLORS.point
  for (const pt of points) {
    const [x, y] = pt as [number, number]
    if (x < xMin || x > xMax || y < yMin || y > yMax) continue
    ctx.beginPath()
    ctx.arc(sx(x), sy(y), 4.5, 0, Math.PI * 2)
    ctx.fill()
  }

  // 坐标轴文字
  ctx.fillStyle = COLORS.sub
  ctx.font = '11px sans-serif'
  ctx.fillText(String(params.xLabel || 'x'), W - pad - 8, sy(0) - 6)
  ctx.fillText(String(params.yLabel || 'y'), sx(0) + 6, pad + 12)
}

function drawGeometry(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  params: Record<string, any>,
  p: number,
) {
  const type = String(params.type || 'triangle')
  const pts = (Array.isArray(params.points) ? params.points : [[0, 0], [4, 0], [2, 3]]) as number[][]
  const labels = (Array.isArray(params.labels) ? params.labels : []) as string[]

  const xs = pts.map((q) => q[0])
  const ys = pts.map((q) => q[1])
  const minX = Math.min(...xs, 0)
  const maxX = Math.max(...xs, 1)
  const minY = Math.min(...ys, 0)
  const maxY = Math.max(...ys, 1)
  const pad = 50
  const sx = (x: number) => pad + ((x - minX) / (maxX - minX || 1)) * (W - pad * 2)
  const sy = (y: number) => H - pad - ((y - minY) / (maxY - minY || 1)) * (H - pad * 2)

  ctx.strokeStyle = COLORS.curve
  ctx.lineWidth = 2.4
  ctx.fillStyle = COLORS.fill

  const n = Math.max(2, Math.ceil(pts.length * Math.min(1, p * 1.4)))
  if (type === 'circle') {
    const [cx, cy] = pts[0] || [0, 0]
    const r = Number(params.r || 2)
    ctx.beginPath()
    ctx.arc(sx(cx), sy(cy), (r / (maxX - minX || 1)) * (W - pad * 2), 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
  } else {
    ctx.beginPath()
    ctx.moveTo(sx(pts[0][0]), sy(pts[0][1]))
    for (let i = 1; i < n; i++) ctx.lineTo(sx(pts[i][0]), sy(pts[i][1]))
    if (n >= 3) ctx.closePath()
    ctx.fill()
    ctx.stroke()
  }

  // 顶点标注
  ctx.fillStyle = COLORS.accent
  ctx.font = '600 13px sans-serif'
  pts.forEach((q, i) => {
    if (!labels[i]) return
    ctx.fillText(labels[i], sx(q[0]) + 6, sy(q[1]) - 6)
  })
}

function drawNumberLine(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  params: Record<string, any>,
  p: number,
) {
  const min = Number(params.min ?? -3)
  const max = Number(params.max ?? 3)
  const marks = (Array.isArray(params.marks) ? params.marks : []) as any[]
  const pad = 50
  const y = H / 2
  const sx = (x: number) => pad + ((x - min) / (max - min || 1)) * (W - pad * 2)

  ctx.strokeStyle = COLORS.axis
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(pad, y)
  ctx.lineTo(W - pad, y)
  ctx.stroke()
  // 箭头
  ctx.beginPath()
  ctx.moveTo(W - pad, y)
  ctx.lineTo(W - pad - 10, y - 5)
  ctx.moveTo(W - pad, y)
  ctx.lineTo(W - pad - 10, y + 5)
  ctx.stroke()

  ctx.fillStyle = COLORS.sub
  ctx.font = '12px sans-serif'
  for (let x = Math.ceil(min); x <= max; x++) {
    ctx.beginPath()
    ctx.moveTo(sx(x), y - 5)
    ctx.lineTo(sx(x), y + 5)
    ctx.stroke()
    ctx.fillText(String(x), sx(x) - 4, y + 20)
  }

  const upto = Math.ceil(marks.length * Math.min(1, p * 1.4))
  ctx.fillStyle = COLORS.point
  ctx.font = '600 13px sans-serif'
  for (let i = 0; i < upto; i++) {
    const m = marks[i]
    if (!Array.isArray(m)) continue
    ctx.beginPath()
    ctx.arc(sx(Number(m[0])), y, 6, 0, Math.PI * 2)
    ctx.fill()
    if (m[1]) ctx.fillText(String(m[1]), sx(Number(m[0])) + 9, y - 8)
  }
}

function drawTable(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  params: Record<string, any>,
  p: number,
) {
  const headers = (Array.isArray(params.headers) ? params.headers : ['步骤', '内容']) as string[]
  const rows = (Array.isArray(params.rows) ? params.rows : []) as any[][]
  const colW = (W - 60) / headers.length
  const rowH = 34
  const upto = Math.max(1, Math.ceil(rows.length * Math.min(1, p * 1.3)))

  ctx.strokeStyle = COLORS.axis
  ctx.lineWidth = 1.2
  ctx.font = '13px sans-serif'
  ctx.textBaseline = 'middle'

  // 表头
  ctx.fillStyle = 'rgba(56, 189, 248, 0.16)'
  ctx.fillRect(30, 24, colW * headers.length, rowH)
  headers.forEach((h, i) => {
    ctx.strokeRect(30 + i * colW, 24, colW, rowH)
    ctx.fillStyle = COLORS.text
    ctx.fillText(String(h), 38 + i * colW, 24 + rowH / 2)
  })
  // 行
  for (let r = 0; r < upto && r < rows.length; r++) {
    const y = 24 + rowH * (r + 1)
    ctx.fillStyle = r % 2 ? 'rgba(148,163,184,0.08)' : 'transparent'
    ctx.fillRect(30, y, colW * headers.length, rowH)
    const cells = rows[r] || []
    cells.forEach((c, i) => {
      ctx.strokeRect(30 + i * colW, y, colW, rowH)
      ctx.fillStyle = COLORS.text
      ctx.fillText(String(c).slice(0, 22), 38 + i * colW, y + rowH / 2)
    })
  }
  ctx.textBaseline = 'alphabetic'
}

function drawSteps(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  params: Record<string, any>,
  p: number,
) {
  const steps = (Array.isArray(params.steps) ? params.steps : []) as string[]
  const upto = Math.max(1, Math.ceil(steps.length * Math.min(1, p * 1.5)))
  ctx.font = '16px sans-serif'
  ctx.textBaseline = 'middle'
  steps.slice(0, upto).forEach((s, i) => {
    const y = 46 + i * 40
    // 序号圆
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)'
    ctx.beginPath()
    ctx.arc(42, y, 13, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = COLORS.curve
    ctx.font = '600 13px sans-serif'
    ctx.fillText(String(i + 1), 38, y)
    // 文本
    ctx.font = '16px sans-serif'
    ctx.fillStyle = COLORS.text
    ctx.fillText(String(s).slice(0, 40), 66, y)
    // 连接线
    if (i < upto - 1) {
      ctx.strokeStyle = 'rgba(148,163,184,0.4)'
      ctx.lineWidth = 1.4
      ctx.beginPath()
      ctx.moveTo(42, y + 14)
      ctx.lineTo(42, y + 26)
      ctx.stroke()
    }
  })
  ctx.textBaseline = 'alphabetic'
}
