import { useCallback, useEffect, useRef, useState } from 'react'

import { btnSecondary, inputClass } from '../../types/teacher'

import type { BookChapter } from '../../types/teacher'

import { buildTeacherRootApiUrl } from '../../lib/apiBase'

import type { BookDocxCleanStats } from '../../lib/bookDocxClean'

import BookDocxCleanResultModal from './BookDocxCleanResultModal'
import { submitBookImport, fetchBookImportStatus, retryBookImport } from '../../lib/bookImportApi'


interface Props {

  /** 教师 ID（任务归属校验用） */
  teacherId: string

  open: boolean

  onClose: () => void

  onImportJson: (json: Record<string, unknown>) => void

  onImportPdf: (file: File) => Promise<void>

  onImportImages: (files: File[]) => Promise<void>

  onImportDocx?: (

    chapters: BookChapter[],

    meta: { formulaCount?: number; message: string; cleanStats?: BookDocxCleanStats },

  ) => void

  loading?: boolean

}


async function fileToBase64(file: File): Promise<string> {

  const buf = await file.arrayBuffer()

  const bytes = new Uint8Array(buf)

  let binary = ''

  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)

  return btoa(binary)

}


export default function BookOcrImportModal({

  open,
  teacherId,

  onClose,

  onImportJson,

  onImportPdf,

  onImportImages,

  onImportDocx,

  loading,

}: Props) {

  const [docxLoading, setDocxLoading] = useState(false)

  const [status, setStatus] = useState<string | null>(null)

    // ★ 异步任务：提交后轮询，不阻塞页面
  const [importTaskId, setImportTaskId] = useState<string | null>(null)
  const [importTaskError, setImportTaskError] = useState<string>('')
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [cleanResult, setCleanResult] = useState<{

    stats: BookDocxCleanStats

    summary: string

    chapters: BookChapter[]

    formulaCount?: number

  } | null>(null)


  /** 轮询任务状态（5 秒一次，与批量拆题一致） */
  function startPolling(taskId: string) {
    if (pollRef.current) clearInterval(pollRef.current)
    pollRef.current = setInterval(async () => {
      try {
        const progress = await fetchBookImportStatus(teacherId, taskId)
        if (progress.status === 'completed') {
          stopPolling()
          const chapters = progress.chapters ?? []
          if (!chapters.length) {
            setStatus('❌ 清洗完成但未解析出章节')
            setImportTaskError('解析结果为空')
            return
          }
          setStatus(null)
          setCleanResult({
            stats: progress.cleanStats || {},
            summary: progress.cleanSummary || `已导入 ${chapters.length} 章`,
            chapters,
            formulaCount: progress.formulaCount,
          })
        } else if (progress.status === 'failed') {
          stopPolling()
          const msg = progress.error_message || '清洗失败'
          setStatus(`❌ 导入失败：${msg}`)
          setImportTaskError(msg)
        } else {
          setStatus(
            progress.status === 'running'
              ? '正在后台清洗（水印过滤 · 公式转 LaTeX · 段落规整）…'
              : '排队中…',
          )
        }
      } catch (err) {
        // 单次轮询失败不终止任务（可能是网络抖动），继续轮询
        console.warn('[bookImport] 轮询失败', err)
      }
    }, 5000)
  }


  function stopPolling() {
    if (pollRef.current) {
      clearInterval(pollRef.current)
      pollRef.current = null
    }
  }

  // 组件卸载时停止轮询，避免后台定时器泄漏
  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [])

  if (!open) return null


  const busy = loading || docxLoading


  const handleJsonFile = async (file: File) => {

    const text = await file.text()

    const json = JSON.parse(text) as Record<string, unknown>

    onImportJson(json)

  }
  // ★ 异步导入：提交 → 后端清洗 → 页面轮询（清洗不在页面脚本里跑）
  async function handleDocxUpload(file: File) {
    setDocxLoading(true)
    setImportTaskError('')
    setStatus('正在提交 DOCX…')

    try {
      const { taskId } = await submitBookImport(teacherId, file)
      setImportTaskId(taskId)
      setStatus('已提交，正在后台清洗（水印过滤 · 公式转 LaTeX · 段落规整）…')
      startPolling(taskId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setStatus(`❌ 提交失败：${msg}`)
      setImportTaskError(msg)
    } finally {
      setDocxLoading(false)
    }
  }

  /** 失败重试 */
  async function handleRetryImport() {
    if (!importTaskId) return
    setImportTaskError('')
    setStatus('正在重新提交清洗…')
    try {
      await retryBookImport(teacherId, importTaskId)
      setStatus('已重新开始清洗…')
      startPolling(importTaskId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setStatus(`❌ 重试失败：${msg}`)
      setImportTaskError(msg)
    }
  }


  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {

    const file = e.target.files?.[0]

    e.target.value = ''

    if (!file) return


    const lower = file.name.toLowerCase()

    if (lower.endsWith('.docx')) {

      void handleDocxUpload(file)

      return

    }

    if (lower.endsWith('.doc')) {

      setStatus('❌ 暂不支持旧版 .doc，请用 Word 另存为 .docx 后导入')

      return

    }

    if (lower.endsWith('.pdf')) {

      void onImportPdf(file)

      return

    }

    if (/\.(png|jpe?g|webp|gif)$/i.test(lower)) {

      void onImportImages([file])

    }

  }


  const finishImport = () => {

    if (!cleanResult) return

    onImportDocx?.(cleanResult.chapters, {

      formulaCount: cleanResult.formulaCount,

      message: cleanResult.summary,

      cleanStats: cleanResult.stats,

    })

    setCleanResult(null)

  }


  return (

    <>

      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">

        <div className="w-full max-w-md rounded-xl border border-[#E5E6EB] bg-white p-5 shadow-xl">

          <h3 className="text-lg font-semibold text-[#1D2129]">辅导书 · 视觉识别导入</h3>

          <p className="mt-2 text-xs text-[#4E5969]">

            支持 Word(.docx)、手写 PDF、拍照图片或 WorkBuddy JSON。导入后自动过滤水印、转译公式、规整段落。

          </p>

          {status && (
            <div className="mt-3 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs text-[#0A9FCF]">
              {status}
              {importTaskId && (
                <span className="mt-1 block text-[10px] text-[#0A9FCF]/70">任务 ID：{importTaskId}</span>
              )}
              {importTaskError && (
                <button
                  type="button"
                  onClick={handleRetryImport}
                  className="mt-2 w-full rounded border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs text-[#0A9FCF] hover:bg-cyan-500/20"
                >
                  重试清洗
                </button>
              )}
            </div>
          )}

<div className="mt-4 space-y-3">

            <label className="block">

              <span className="mb-1 block text-xs text-[#4E5969]">Word 文档 / PDF / 图片</span>

              <input

                type="file"

                accept=".pdf,.png,.jpg,.jpeg,.webp,.docx,.DOCX,image/*,application/pdf"

                className={`${inputClass} text-sm`}

                disabled={busy}

                onChange={handleFileChange}

              />

            </label>


            <label className="block">

              <span className="mb-1 block text-xs text-[#4E5969]">拍照 / 扫描图片（可多选）</span>

              <input

                type="file"

                accept="image/*,.jpg,.jpeg,.png,.webp"

                multiple

                className={`${inputClass} text-sm`}

                disabled={busy}

                onChange={(e) => {

                  const files = Array.from(e.target.files ?? [])

                  if (files.length) void onImportImages(files)

                }}

              />

            </label>


            <label className="block">

              <span className="mb-1 block text-xs text-[#4E5969]">手写 PDF（最多 8 页）</span>

              <input

                type="file"

                accept=".pdf,application/pdf"

                className={`${inputClass} text-sm`}

                disabled={busy}

                onChange={(e) => {

                  const f = e.target.files?.[0]

                  if (f) void onImportPdf(f)

                }}

              />

            </label>


            <label className="block">

              <span className="mb-1 block text-xs text-[#4E5969]">WorkBuddy / OCR JSON 文件</span>

              <input

                type="file"

                accept=".json,application/json"

                className={`${inputClass} text-sm`}

                disabled={busy}

                onChange={(e) => {

                  const f = e.target.files?.[0]

                  if (f) void handleJsonFile(f).catch(() => alert('JSON 解析失败'))

                }}

              />

            </label>

          </div>


          <div className="mt-5 flex justify-end gap-2">

            <button type="button" className={btnSecondary} onClick={onClose} disabled={busy}>

              关闭

            </button>

            {busy && (

              <span className="self-center text-xs text-[#0A9FCF]">

                {docxLoading ? 'DOCX 解析与清洗中…' : '豆包视觉识别中…'}

              </span>

            )}

          </div>

        </div>

      </div>


      {cleanResult && (

        <BookDocxCleanResultModal

          open

          stats={cleanResult.stats}

          summary={cleanResult.summary}

          onClose={finishImport}

        />

      )}

    </>

  )

}


