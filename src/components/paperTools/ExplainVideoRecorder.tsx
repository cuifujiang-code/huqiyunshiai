/**
 * src/components/paperTools/ExplainVideoRecorder.tsx —— 讲解动画视频录制
 *
 * 原理（服务端无 ffmpeg/Chromium，改为浏览器端录制）：
 *   1. 用离屏 Canvas 逐帧绘制每一幕的动画（与预览用同一套绘制代码）
 *   2. canvas.captureStream(fps) + MediaRecorder 采集
 *   3. 录制结束得到 Blob，交给浏览器下载
 *
 * 优点：公式用 KaTeX 渲染成图后录制，清晰度高；不需要服务器渲染视频。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import ExplainAnimationView from './ExplainAnimationView'
import type { ExplainScript, VideoPlan } from '../../lib/paperTools'

interface Props {
  script: ExplainScript
  plan?: VideoPlan
  onRecorded?: (blob: Blob, filename: string) => void
}

const MIME_CANDIDATES = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4',
]

export default function ExplainVideoRecorder({ script, plan, onRecorded }: Props) {
  const width = plan?.width ?? 1280
  const height = plan?.height ?? 720
  const fps = plan?.fps ?? 30

  const [recording, setRecording] = useState(false)
  const [sceneIdx, setSceneIdx] = useState(0)
  const [progress, setProgress] = useState(0)
  const [status, setStatus] = useState<string>('')
  const [error, setError] = useState<string>('')

  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<BlobPart[]>([])
  const timerRef = useRef<number | null>(null)
  const startedAtRef = useRef(0)
  const rafRef = useRef<number | null>(null)

  const scenes = script?.scenes || []
  const currentScene = scenes[sceneIdx]

  // 预览播放（非录制模式）
  useEffect(() => {
    if (recording) return
    setProgress(0)
  }, [sceneIdx, recording])

  const stop = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    const rec = recorderRef.current
    if (rec && rec.state !== 'inactive') {
      rec.stop()
    }
  }, [])

  const start = useCallback(async () => {
    if (recording || !scenes.length) return
    setError('')

    // 找到浏览器支持的 mime
    const mime = MIME_CANDIDATES.find((m) =>
      typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m),
    )
    if (!mime) {
      setError('当前浏览器不支持视频录制（MediaRecorder），建议使用 Chrome 或 Edge')
      return
    }

    // 录制用的离屏画布
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      setError('无法创建录制画布')
      return
    }

    let stream: MediaStream
    try {
      stream = canvas.captureStream(fps)
    } catch (e) {
      setError('浏览器不支持 canvas 录制：' + (e instanceof Error ? e.message : String(e)))
      return
    }

    let rec: MediaRecorder
    try {
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_000_000 })
    } catch (e) {
      setError('录制器创建失败：' + (e instanceof Error ? e.message : String(e)))
      return
    }

    chunksRef.current = []
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data)
    }
    rec.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: mime })
      chunksRef.current = []
      const ext = mime.includes('mp4') ? 'mp4' : 'webm'
      const filename = `${script.topic || '讲解动画'}_讲解视频.${ext}`
      onRecorded?.(blob, filename)
      setStatus(`录制完成：${(blob.size / 1024 / 1024).toFixed(1)} MB`)
      setRecording(false)
      setSceneIdx(0)
      setProgress(0)
    }

    recorderRef.current = rec
    rec.start(200)

    setRecording(true)
    setStatus('录制中…')
    setSceneIdx(0)
    startedAtRef.current = performance.now()

    // 逐幕推进：按 duration 停留，到点切下一幕
    let idx = 0
    const totalMs = scenes.reduce((sum, s) => sum + Math.max(1, s.duration || 8) * 1000, 0)

    const tick = () => {
      const elapsed = performance.now() - startedAtRef.current
      if (elapsed >= totalMs) {
        stop()
        return
      }
      // 计算当前幕与幕内进度
      let acc = 0
      let cur = 0
      let within = 0
      for (let i = 0; i < scenes.length; i++) {
        const d = Math.max(1, scenes[i].duration || 8) * 1000
        if (elapsed < acc + d) {
          cur = i
          within = (elapsed - acc) / d
          break
        }
        acc += d
        cur = i
        within = 1
      }
      if (cur !== sceneIdx) setSceneIdx(cur)
      setProgress(Math.max(0, Math.min(1, within)))
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [recording, scenes, fps, width, height, script.topic, onRecorded, stop, sceneIdx])

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      const rec = recorderRef.current
      if (rec && rec.state !== 'inactive') rec.stop()
    }
  }, [])

  const totalDuration = scenes.reduce((sum, s) => sum + (s.duration || 0), 0)

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#E5E6EB] bg-white/60 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm text-[#4E5969]">
            {scenes.length} 幕 · 总时长约 {totalDuration} 秒 · {width}×{height} · {fps}fps
          </div>
          <div className="flex gap-2">
            {!recording ? (
              <button
                onClick={start}
                disabled={!scenes.length}
                className="rounded-lg bg-gradient-to-r from-cyan-500 to-blue-500 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                🎬 开始录制视频
              </button>
            ) : (
              <button
                onClick={stop}
                className="rounded-lg bg-red-500 px-4 py-2 text-sm font-medium text-white"
              >
                ⏹ 停止录制
              </button>
            )}
          </div>
        </div>

        {/* 预览画布（录制时按 progress 精确渲染） */}
        <div className="flex justify-center">
          {currentScene ? (
            <ExplainAnimationView
              scene={currentScene}
              width={Math.min(width, 680)}
              height={Math.min(height, 382)}
              progress={recording ? progress : undefined}
              showCaption
            />
          ) : (
            <div className="flex h-40 items-center justify-center text-[#86909C]">
              暂无分镜
            </div>
          )}
        </div>

        {status && (
          <div className="mt-3 text-center text-sm text-[#0A9FCF]">{status}</div>
        )}
        {error && (
          <div className="mt-3 rounded-lg bg-red-500/15 px-3 py-2 text-sm text-[#F53F3F]">
            {error}
          </div>
        )}

        {/* 幕次列表 */}
        {scenes.length > 0 && (
          <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {scenes.map((s, i) => (
              <button
                key={s.index}
                onClick={() => !recording && setSceneIdx(i)}
                className={`rounded-lg border px-3 py-2 text-left text-xs transition ${
                  i === sceneIdx
                    ? 'border-cyan-400 bg-cyan-500/15 text-[#0A9FCF]'
                    : 'border-[#E5E6EB] bg-white/40 text-[#4E5969] hover:border-[#E5E6EB]'
                }`}
              >
                <div className="font-medium">
                  {s.index}. {s.title}
                </div>
                <div className="mt-1 flex items-center gap-2 text-[11px] opacity-80">
                  <span className="rounded bg-[#F2F3F5]/70 px-1.5 py-0.5">
                    {s.animation.type}
                  </span>
                  <span>{s.duration}s</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      <p className="text-xs text-[#86909C]">
        说明：视频在你的浏览器本地录制与导出，服务器不做视频合成 —— 这样公式与图形渲染更清晰，
        也不消耗服务器算力。录完可直接下载后上传到你的资源库或发给学生。
      </p>
    </div>
  )
}
