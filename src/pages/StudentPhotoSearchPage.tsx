import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import DashboardHeader from '../components/layout/DashboardHeader'
import PhotoSearchResultView from '../components/photoSearch/PhotoSearchResultView'
import { useAuth } from '../context/AuthContext'
import { compressAnswerSheetForUpload, formatFileSize } from '../lib/answerSheetCompress'
import { fileToBase64 } from '../lib/fileBase64'
import { fetchPhotoSearchHistory, submitPhotoSearch } from '../lib/fetchPhotoSearch'
import { fetchMistakeBook } from '../lib/fetchMistakeBook'
import type { MistakeItem } from '../lib/fetchMistakeBook'
import MistakeVariantPanel from '../components/student/MistakeVariantPanel'
import QuickPracticePanel from '../components/student/QuickPracticePanel'
import {
  isClientOcrTextUsable,
  recognizePhotoImageClient,
  shouldRetryWithClientOcr,
} from '../lib/photoClientOcr'
import type { PhotoSearchHistoryItem, PhotoSearchResult, SearchStatus } from '../types/photoSearch'
import { historyItemToResult } from '../types/photoSearch'

type Tab = 'search' | 'history' | 'mistakes'

/** 三阶段加载文字 */
const LOADING_STAGES = [
  { label: 'OCR 识别中…', icon: '🔍', duration: 0 },
  { label: '匹配题库中…', icon: '📚', duration: 6000 },
  { label: '生成解题思路中…', icon: '🧠', duration: 18000 },
] as const

export default function StudentPhotoSearchPage() {
  const navigate = useNavigate()
  const { user, profile } = useAuth()
  const userId = user?.id ?? profile?.id ?? ''

  const cameraRef = useRef<HTMLInputElement>(null)
  const albumRef = useRef<HTMLInputElement>(null)

  // ---- Tab ----
  const [tab, setTab] = useState<Tab>('search')

  // ---- 图片预览 ----
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [fileSize, setFileSize] = useState(0)
  const [pendingBase64, setPendingBase64] = useState<string | null>(null)

  // ---- 搜题状态 ----
  const [searching, setSearching] = useState(false)
  const [searchStatus, setSearchStatus] = useState<SearchStatus | null>(null)
  const [result, setResult] = useState<PhotoSearchResult | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // ---- no_match 编辑 ----
  const [editedOcrText, setEditedOcrText] = useState('')

  // ---- 三阶段加载动画 ----
  const [loadingStage, setLoadingStage] = useState(0)

  // ---- 历史 ----
  const [history, setHistory] = useState<PhotoSearchHistoryItem[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)

  // ---- 错题本 ----
  const [mistakes, setMistakes] = useState<MistakeItem[]>([])
  const [mistakesLoading, setMistakesLoading] = useState(false)
  /** 当前打开变式练习面板的错题（null = 未打开） */
  const [variantMistake, setVariantMistake] = useState<MistakeItem | null>(null)
  const [quickMistake, setQuickMistake] = useState<MistakeItem | null>(null)

  const clearPreview = useCallback(() => {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    setPreviewUrl(null)
    setPendingBase64(null)
    setFileName('')
    setFileSize(0)
  }, [previewUrl])

  /** 重置搜题状态 */
  const resetSearchState = useCallback(() => {
    setSearchStatus(null)
    setResult(null)
    setEditedOcrText('')
    setNotice(null)
  }, [])

  // ---- 三阶段加载轮播 ----
  useEffect(() => {
    if (!searching) {
      setLoadingStage(0)
      return
    }
    const startTime = Date.now()
    const timer = setInterval(() => {
      const elapsed = Date.now() - startTime
      for (let i = LOADING_STAGES.length - 1; i >= 0; i--) {
        if (elapsed >= LOADING_STAGES[i].duration) {
          setLoadingStage(i)
          break
        }
      }
    }, 800)
    return () => clearInterval(timer)
  }, [searching])

  // ---- 加载历史 ----
  const loadHistory = useCallback(async () => {
    if (!userId) return
    setHistoryLoading(true)
    const res = await fetchPhotoSearchHistory(userId)
    if (res.success && res.items) setHistory(res.items)
    else if (res.message) setNotice(res.message)
    setHistoryLoading(false)
  }, [userId])

  // ---- 加载错题本 ----
  const loadMistakes = useCallback(async () => {
    if (!userId) return
    setMistakesLoading(true)
    const res = await fetchMistakeBook(userId)
    if (res.success) setMistakes(res.items || [])
    else if (res.message) setNotice(res.message)
    setMistakesLoading(false)
  }, [userId])

  useEffect(() => {
    if (tab === 'history') loadHistory()
    if (tab === 'mistakes') loadMistakes()
  }, [tab, loadHistory, loadMistakes])

  // ---- 处理图片 ----
  const handleImageFile = async (raw: File | undefined) => {
    if (!raw || !raw.type.startsWith('image/')) {
      setNotice('请选择图片文件')
      return
    }
    resetSearchState()
    try {
      const compressed = await compressAnswerSheetForUpload(raw)
      const base64 = await fileToBase64(compressed)
      clearPreview()
      setPreviewUrl(URL.createObjectURL(compressed))
      setFileName(compressed.name)
      setFileSize(compressed.size)
      setPendingBase64(base64)
    } catch {
      setNotice('图片处理失败，请换一张重试')
    }
  }

  // ---- 执行搜题 ----
  const handleSearch = async () => {
    if (!pendingBase64) {
      setNotice('请先拍照或选择相册图片')
      return
    }
    setSearching(true)
    setNotice(null)
    resetSearchState()

    let res = await submitPhotoSearch({
      userId: userId || undefined,
      imageBase64: pendingBase64,
      imageName: fileName || 'photo.jpg',
    })

    if (!res.success && shouldRetryWithClientOcr(res) && previewUrl) {
      setNotice('服务端识别失败，正在使用本机 OCR 识别…')
      try {
        const clientText = await recognizePhotoImageClient(previewUrl, (msg) => setNotice(msg))
        if (isClientOcrTextUsable(clientText)) {
          res = await submitPhotoSearch({
            userId: userId || undefined,
            imageBase64: pendingBase64,
            imageName: fileName || 'photo.jpg',
            clientOcrText: clientText,
          })
        } else {
          setNotice('本机 OCR 未能识别足够文字，请换一张更清晰的图片')
        }
      } catch (ocrErr) {
        console.warn('[photoSearch] 本机 OCR 失败', ocrErr)
        setNotice('本机 OCR 失败，请换一张更清晰的图片重试')
      }
    }

    setSearching(false)

    if (res.success && res.result) {
      const status = res.result.searchStatus || 'success'
      setSearchStatus(status)
      setResult(res.result)
      if (status === 'no_match') {
        setEditedOcrText(res.result.ocrText || '')
        setNotice('OCR 识别成功，但未在题库中找到匹配题目')
      } else {
        setNotice(res.message ?? '搜题完成')
      }
      void loadHistory()
    } else {
      // API 返回失败
      const status = res.searchStatus || (res.message?.includes('模糊') ? 'blurry' : 'network_error')
      setSearchStatus(status)

      // blurry 状态需要保留预览图以便重试
      if (status === 'network_error') {
        // 保留图片预览
        setNotice(res.message ?? null)
      } else if (status === 'blurry') {
        setNotice(res.message || '图片字迹模糊无法识别')
      } else {
        setNotice(res.message || '搜题失败，请稍后重试')
      }
    }
  }

  // ---- no_match 状态下用编辑后文本重新搜索 ----
  const handleReSearch = async () => {
    if (!editedOcrText.trim()) return
    setSearching(true)
    setNotice(null)

    // 用编辑后的 OCR 文本重新提交
    const res = await submitPhotoSearch({
      userId: userId || undefined,
      imageBase64: pendingBase64!,
      imageName: fileName || 'photo.jpg',
      editedOcrText: editedOcrText.trim(),
    })

    setSearching(false)

    if (res.success && res.result) {
      const status = res.result.searchStatus || 'success'
      setSearchStatus(status)
      setResult(res.result)
      if (status === 'no_match') {
        setNotice('仍未匹配到题目，请尝试修改题干关键词后重试')
      } else {
        setNotice(res.message ?? '搜题完成')
      }
      void loadHistory()
    } else {
      setNotice(res.message || '重新搜索失败')
    }
  }

  // ---- 打开历史记录 ----
  const openHistoryItem = (item: PhotoSearchHistoryItem) => {
    setTab('search')
    const r = historyItemToResult(item)
    setResult(r)
    setSearchStatus('success')
    setNotice(`历史记录 · ${new Date(item.created_at).toLocaleString('zh-CN')}`)
  }

  // ---- 打开错题本 ----
  // 错题由「试卷批改诊断」自动归集（见后端 paperAnalysisService → mistakeBookStore）。
  // 拍照搜题场景下，没有结构化判分数据可写，因此这里直接跳到错题列表供复习。
  const handleAddToMistakeBook = () => {
    setTab('mistakes')
  }

  // ---- 同类题练习：直接用搜题结果里的 similarRecommendations（真实数据，不再是假按钮）----
  const handleSimilarQuestions = () => {
    const list = (result as any)?.similarRecommendations
    if (Array.isArray(list) && list.length > 0) {
      const text = list
        .slice(0, 3)
        .map((x: any, i: number) => `${i + 1}. ${String(x?.title || '同类题')}（${String(x?.reason || '')}）`)
        .join('；')
      setNotice(`同类题推荐：${text}`)
    } else {
      setNotice('本题暂无同类题推荐，可到「试题试卷」按知识点检索')
    }
    window.setTimeout(() => setNotice(null), 6000)
  }

  // ---- blurry: 重新拍照 ----
  const handleRetake = () => {
    resetSearchState()
    cameraRef.current?.click()
  }

  // ---- blurry: 从相册重选 ----
  const handleReselect = () => {
    resetSearchState()
    albumRef.current?.click()
  }

  // ---- network_error: 重试 ----
  const handleRetry = () => {
    void handleSearch()
  }

  // ---- network_error: 取消 ----
  const handleCancelNetworkError = () => {
    setSearchStatus(null)
    setNotice(null)
  }

  // ---- 当前阶段对应的 UI ----
  const showPreviewImage = previewUrl && (searchStatus !== 'blurry' || searching)
  const showCropHint = previewUrl && !searching && searchStatus === null
  const showResult = searchStatus && searchStatus !== 'network_error'

  return (
    <div className="min-h-screen bg-[#F5F7FA] text-[#1D2129]">
      <DashboardHeader
        title="拍照搜题"
        backTo="/student/dashboard"
        backLabel="返回学习中心"
        featureNavRole="student"
      />

      <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        {/* Tab 切换 */}
        <div className="mb-6 flex gap-2 rounded-xl border border-[#E5E6EB] bg-white/50 p-1">
          <button
            type="button"
            onClick={() => setTab('search')}
            className={`flex-1 rounded-lg py-2 text-sm font-medium transition ${
              tab === 'search' ? 'bg-blue-600 text-white' : 'text-[#4E5969] hover:text-white'
            }`}
          >
            拍照搜题
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`flex-1 rounded-lg py-2 text-sm font-medium transition ${
              tab === 'history' ? 'bg-blue-600 text-white' : 'text-[#4E5969] hover:text-white'
            }`}
          >
            搜索历史
          </button>
          <button
            type="button"
            onClick={() => setTab('mistakes')}
            className={`flex-1 rounded-lg py-2 text-sm font-medium transition ${
              tab === 'mistakes' ? 'bg-blue-600 text-white' : 'text-[#4E5969] hover:text-white'
            }`}
          >
            错题本
          </button>
        </div>

        {/* ============ 搜题 Tab ============ */}
        {tab === 'search' && (
          <div className="space-y-6">
            {/* 功能说明 */}
            <p className="text-sm text-[#4E5969]">
              拍摄或上传题目照片，系统将使用豆包视觉 OCR 识别文字，并结合题库与 AI 给出答案与解析。
            </p>

            {/* 相机 / 相册按钮 */}
            <div className="flex flex-wrap gap-3">
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  void handleImageFile(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <input
                ref={albumRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  void handleImageFile(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => cameraRef.current?.click()}
                className="rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-5 py-2.5 text-sm font-semibold shadow-lg shadow-blue-600/25"
              >
                📷 拍照
              </button>
              <button
                type="button"
                onClick={() => albumRef.current?.click()}
                className="rounded-xl border border-[#E5E6EB] px-5 py-2.5 text-sm text-[#1D2129] hover:border-blue-500/50"
              >
                🖼️ 从相册选择
              </button>
              {previewUrl && !searching && searchStatus !== 'blurry' && (
                <button
                  type="button"
                  onClick={() => {
                    clearPreview()
                    resetSearchState()
                  }}
                  className="rounded-xl border border-[#E5E6EB] px-4 py-2.5 text-sm text-[#4E5969]"
                >
                  清除图片
                </button>
              )}
            </div>

            {/* 相机取景框提示 */}
            {!previewUrl && (
              <div className="rounded-xl border border-dashed border-[#E5E6EB] bg-white/40 p-4 text-center">
                <p className="text-sm text-[#0A9FCF]/80">
                  📐 对准整道题目，不要多题混拍
                </p>
              </div>
            )}

            {/* 图片预览 */}
            {previewUrl && !searching && (searchStatus === null || searchStatus === 'blurry' || searchStatus === 'network_error') && (
              <div className="overflow-hidden rounded-xl border border-[#E5E6EB]">
                <img src={previewUrl} alt="题目预览" className="max-h-72 w-full object-contain bg-black/40" />
                {fileSize > 0 && (
                  <p className="border-t border-[#E5E6EB] px-3 py-2 text-xs text-[#86909C]">
                    {fileName} · {formatFileSize(fileSize)}
                  </p>
                )}
              </div>
            )}

            {/* 裁剪提示 — 仅在选了图但未搜索时显示 */}
            {showCropHint && (
              <p className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-4 py-2 text-sm text-[#D97706]/90">
                ⚠️ 只保留 1 道题目，多题会降低识别成功率
              </p>
            )}

            {/* 开始搜题按钮 */}
            {!searching && searchStatus === null && (
              <button
                type="button"
                disabled={!pendingBase64}
                onClick={() => void handleSearch()}
                className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 py-3 text-sm font-semibold disabled:opacity-50 shadow-lg shadow-blue-600/25"
              >
                开始搜题
              </button>
            )}

            {/* ============ 搜题中 — 三阶段加载动画 ============ */}
            {searching && (
              <div className="space-y-4 rounded-2xl border border-blue-500/20 bg-white/60 p-6">
                {/* 进度条 */}
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-white">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-blue-500 to-cyan-400 transition-all duration-700 ease-out"
                    style={{ width: `${((loadingStage + 0.5) / LOADING_STAGES.length) * 100}%` }}
                  />
                </div>

                {/* 阶段文字轮播 */}
                <div className="flex items-center justify-center gap-2">
                  <span className="text-lg">{LOADING_STAGES[loadingStage].icon}</span>
                  <span className="text-sm font-medium text-[#0A9FCF] animate-pulse">
                    {LOADING_STAGES[loadingStage].label}
                  </span>
                </div>

                {/* 阶段指示器 */}
                <div className="flex items-center justify-center gap-1.5">
                  {LOADING_STAGES.map((stage, idx) => (
                    <div
                      key={stage.label}
                      className={`h-1.5 rounded-full transition-all duration-500 ${
                        idx < loadingStage
                          ? 'w-6 bg-cyan-400'
                          : idx === loadingStage
                          ? 'w-10 bg-cyan-300 animate-pulse'
                          : 'w-3 bg-[#F2F3F5]'
                      }`}
                    />
                  ))}
                </div>

                <p className="text-center text-xs text-[#86909C]">正在处理图片，请耐心等待…</p>
              </div>
            )}

            {/* 通知 */}
            {notice && !searchStatus && (
              <p className="rounded-lg bg-amber-500/10 px-4 py-2 text-sm text-[#D97706]">{notice}</p>
            )}

            {/* ============ 结果展示 ============ */}
            {showResult && (
              <PhotoSearchResultView
                result={result}
                searchStatus={searchStatus!}
                notice={notice}
                onAddToMistakeBook={handleAddToMistakeBook}
                onSimilarQuestions={handleSimilarQuestions}
                editedOcrText={editedOcrText}
                onEditOcrText={setEditedOcrText}
                onReSearch={handleReSearch}
                onRetake={handleRetake}
                onReselect={handleReselect}
                onRetry={handleRetry}
                onCancelNetworkError={handleCancelNetworkError}
              />
            )}

            {/* 网络错误弹窗在 PhotoSearchResultView 内部 */}
            {searchStatus === 'network_error' && (
              <PhotoSearchResultView
                result={result}
                searchStatus="network_error"
                notice={notice}
                onAddToMistakeBook={handleAddToMistakeBook}
                onSimilarQuestions={handleSimilarQuestions}
                editedOcrText={editedOcrText}
                onEditOcrText={setEditedOcrText}
                onReSearch={handleReSearch}
                onRetake={handleRetake}
                onReselect={handleReselect}
                onRetry={handleRetry}
                onCancelNetworkError={handleCancelNetworkError}
              />
            )}
          </div>
        )}

        {/* ============ 历史 Tab ============ */}
        {tab === 'history' && (
          <div className="space-y-4">
            {!userId && (
              <p className="text-sm text-[#D97706]">请登录后查看搜索历史；本地演示账号可能无法同步云端记录。</p>
            )}
            <button
              type="button"
              onClick={() => void loadHistory()}
              disabled={historyLoading}
              className="text-sm text-[#165DFF] hover:text-[#0A9FCF] disabled:opacity-50"
            >
              {historyLoading ? '加载中…' : '刷新列表'}
            </button>

            {history.length === 0 && !historyLoading && (
              <p className="text-center text-sm text-[#86909C] py-8">暂无搜索记录</p>
            )}

            <ul className="space-y-3">
              {history.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => openHistoryItem(item)}
                    className="w-full rounded-xl border border-[#E5E6EB]/80 bg-white/60 p-4 text-left transition hover:border-blue-500/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-[#86909C]">
                        {new Date(item.created_at).toLocaleString('zh-CN')}
                      </span>
                      {item.source === 'bank' && (
                        <span className="shrink-0 rounded bg-emerald-500/15 px-2 py-0.5 text-xs text-[#00A870]">
                          题库
                        </span>
                      )}
                      {item.source === 'ai' && (
                        <span className="shrink-0 rounded bg-cyan-500/15 px-2 py-0.5 text-xs text-[#0A9FCF]">
                          AI
                        </span>
                      )}
                    </div>
                    <p className="mt-2 line-clamp-2 text-sm text-[#1D2129]">{item.question || item.ocr_text}</p>
                  </button>
                </li>
              ))}
            </ul>

            <button
              type="button"
              onClick={() => navigate('/student/dashboard')}
              className="mt-4 w-full rounded-xl border border-[#E5E6EB] py-2.5 text-sm text-[#4E5969]"
            >
              返回学习中心
            </button>
          </div>
        )}

        {/* ============ 错题本 Tab ============ */}
        {tab === 'mistakes' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-[#E5E6EB] bg-white/60 p-4">
              <h3 className="text-base font-semibold text-[#165DFF]">我的错题本</h3>
              <p className="mt-1 text-xs text-[#86909C]">
                完成「试卷分析与诊断」后，错题会自动归集到这里（题干、正确答案、错因、知识点）。
              </p>
            </div>

            {!userId && (
              <p className="text-sm text-[#D97706]">请登录后查看错题本；本地演示账号可能无法同步云端记录。</p>
            )}
            <button
              type="button"
              onClick={() => void loadMistakes()}
              disabled={mistakesLoading}
              className="text-sm text-[#165DFF] hover:text-[#0A9FCF] disabled:opacity-50"
            >
              {mistakesLoading ? '加载中…' : '刷新列表'}
            </button>

            {mistakes.length === 0 && !mistakesLoading && (
              <div className="relative overflow-hidden rounded-2xl border border-blue-500/20 bg-gradient-to-br from-[#FFFFFF] via-[#FFFFFF] to-blue-950/40 px-6 py-10">
                {/* 背景光晕 */}
                <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-cyan-500/10 blur-3xl" />
                <div className="pointer-events-none absolute -bottom-20 -left-10 h-48 w-48 rounded-full bg-blue-600/10 blur-3xl" />

                <div className="relative flex flex-col items-center text-center">
                  <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600/30 to-cyan-500/20 text-3xl ring-1 ring-cyan-400/25">
                    💎
                  </div>
                  <h4 className="mt-4 text-lg font-semibold text-[#1D2129]">
                    错题本是你的提分宝藏
                  </h4>
                  <p className="mt-2 max-w-md text-sm leading-relaxed text-[#4E5969]">
                    上传你的第一份试卷，AI 将自动为你收集错题、分析错因，
                    并针对每道错题生成变式练习 —— 答对即标记掌握，错题一道一道被消灭。
                  </p>

                  {/* 三步说明 */}
                  <div className="mt-6 grid w-full max-w-lg grid-cols-1 gap-2 sm:grid-cols-3">
                    {[
                      { icon: '📤', title: '上传试卷', desc: '拍照或传 PDF' },
                      { icon: '🤖', title: 'AI 归集', desc: '自动摘出错题' },
                      { icon: '🎯', title: '举一反三', desc: '变式练习巩固' },
                    ].map((s) => (
                      <div
                        key={s.title}
                        className="rounded-xl border border-[#1D2129]/[0.06] bg-[#1D2129]/[0.02] px-3 py-3"
                      >
                        <div className="text-xl">{s.icon}</div>
                        <p className="mt-1 text-xs font-semibold text-[#1D2129]">{s.title}</p>
                        <p className="mt-0.5 text-[11px] text-[#86909C]">{s.desc}</p>
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    onClick={() => navigate('/student/paper-analysis')}
                    className="mt-6 rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 transition hover:from-blue-500 hover:to-cyan-400"
                  >
                    上传第一份试卷 →
                  </button>
                  <p className="mt-2 text-[11px] text-[#86909C]">首次诊断免费</p>
                </div>
              </div>
            )}

            <ul className="space-y-3">
              {mistakes.map((m) => (
                <li
                  key={m.id}
                  className="rounded-xl border border-[#E5E6EB] bg-white/60 p-4 transition hover:border-blue-500/40"
                >
                  {/* 头部：来源 + 题号 + 学科 + 失分 */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded bg-blue-500/15 px-2 py-0.5 text-[#165DFF]">
                        第{m.question_no}题 · {m.question_type || '未分类'}
                      </span>
                      {m.subject && <span className="text-[#4E5969]">{m.subject}</span>}
                      {m.exam_name && <span className="text-[#86909C]">来自：{m.exam_name}</span>}
                      {m.mastered_at && (
                        <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[#00A870]">✓ 已掌握</span>
                      )}
                    </div>
                    <span className="shrink-0 text-xs font-medium text-[#F53F3F]">
                      失 {m.lost_score}/{m.full_score} 分
                    </span>
                  </div>

                  {/* 题干 */}
                  <p className="mt-3 whitespace-pre-wrap break-words text-sm text-[#1D2129]">
                    {m.stem_image_url ? (
                      <img src={m.stem_image_url} alt="题目图片" className="max-h-40 rounded" />
                    ) : (
                      m.stem
                    )}
                  </p>

                  {/* 答案对比（移动端堆叠、桌面并排） */}
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="rounded-lg bg-emerald-500/10 p-2.5">
                      <p className="text-[11px] text-[#00A870]">正确答案</p>
                      <p className="mt-1 break-words text-sm text-emerald-100">{m.standard_answer || '—'}</p>
                    </div>
                    <div className="rounded-lg bg-rose-500/10 p-2.5">
                      <p className="text-[11px] text-[#F53F3F]">我的作答</p>
                      <p className="mt-1 break-words text-sm text-rose-100">{m.student_answer || '（未作答）'}</p>
                    </div>
                  </div>

                  {/* 错因 + 知识点 */}
                  {(m.error_type_name || m.error_reason || m.knowledge_point) && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {m.error_type_name && (
                        <span className="rounded bg-amber-500/15 px-2 py-1 text-xs text-[#D97706]">
                          错因：{m.error_type_name}
                        </span>
                      )}
                      {m.knowledge_point && (
                        <span className="rounded bg-violet-500/15 px-2 py-1 text-xs text-[#722ED1]">
                          知识点：{m.knowledge_point}
                        </span>
                      )}
                    </div>
                  )}
                  {m.error_reason && m.error_reason !== m.error_type_name && (
                    <p className="mt-2 text-xs leading-relaxed text-[#4E5969]">{m.error_reason}</p>
                  )}

                  {/* 举一反三：生成同知识点变式题，答对即标记掌握 */}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setVariantMistake(m)}
                      className="rounded-lg bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-1.5 text-xs font-medium text-white transition hover:from-blue-500 hover:to-cyan-400"
                    >
                      {m.mastered_at ? '再练一道' : '举一反三 · 消灭这道错题'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setQuickMistake(m)}
                      className="rounded-lg border border-blue-500/40 bg-blue-50 px-4 py-1.5 text-xs font-medium text-blue-700 transition hover:bg-blue-100"
                      title="从题库调出 3 道同知识点题目，立刻练"
                    >
                      同题 3 练
                    </button>
                  </div>
                </li>
              ))}
            </ul>

            <button
              type="button"
              onClick={() => navigate('/student/dashboard')}
              className="mt-4 w-full rounded-xl border border-[#E5E6EB] py-2.5 text-sm text-[#4E5969]"
            >
              返回学习中心
            </button>
          </div>
        )}
      </main>

      {/* 同知识点 3 题即时练 */}
      {quickMistake && userId && (
        <QuickPracticePanel
          mistake={quickMistake}
          userId={userId}
          onClose={() => setQuickMistake(null)}
        />
      )}

      {/* 举一反三 · 变式练习面板 */}
      {variantMistake && userId && (
        <MistakeVariantPanel
          mistake={variantMistake}
          userId={userId}
          onClose={() => setVariantMistake(null)}
          onMastered={() => {
            setVariantMistake(null)
            void loadMistakes()
          }}
        />
      )}
    </div>
  )
}
