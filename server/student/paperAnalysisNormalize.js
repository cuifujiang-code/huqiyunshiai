/**
 * 试卷分析请求体归一化（同步接口与异步接口共用）
 * 从 studentRoute.js 原同步路由里抽出，避免两条路径逻辑分叉。
 */

/** base64 字符串 → Buffer（支持 data URL 与裸 base64） */
export function decodeFilePayload(payload) {
  if (!payload) return null
  if (payload.buffer) return Buffer.from(payload.buffer)
  const b64 = String(payload.base64 || '').replace(/^data:[^;]+;base64,/, '')
  if (!b64) return null
  return Buffer.from(b64, 'base64')
}

/**
 * @param {object} body 请求体
 * @returns {{ userId:string, subject:string, grade:string, normalized:Array }} 或抛错
 */
export function normalizeAnalysisBody(body) {
  const {
    userId,
    subject = '数学',
    grade = '高三',
    papers = [],
  } = body ?? {}

  if (!userId || !String(userId).trim()) {
    const e = new Error('缺少 userId'); e.status = 400; throw e
  }
  if (!Array.isArray(papers) || !papers.length) {
    const e = new Error('请至少上传一份试卷'); e.status = 400; throw e
  }

  const normalized = papers.map((p) => ({
    examName: p.examName?.trim() || '未命名试卷',
    examDate: p.examDate?.trim() || '',
    subject: p.subject || subject,
    grade: p.grade || grade,
    examText: p.examText || '',
    answerSheetText: p.answerSheetText || '',
    uploadedAnswers: p.uploadedAnswers || null,
    // 分值四级来源 + rubric推断开关（P0/P1 护栏）
    scoringRubricScores: p.scoringRubricScores || null,
    aiScores: p.aiScores || null,
    defaultScores: p.defaultScores === undefined ? undefined : p.defaultScores,
    enableRubricInference: p.enableRubricInference,
    examFile: p.examFile
      ? { buffer: decodeFilePayload(p.examFile), fileName: p.examFile.fileName }
      : null,
    answerSheet: p.answerSheet
      ? {
          buffer: decodeFilePayload(p.answerSheet),
          fileName: p.answerSheet.fileName,
          mimeType: p.answerSheet.mimeType,
        }
      : null,
    answerFile: p.answerFile
      ? { buffer: decodeFilePayload(p.answerFile), fileName: p.answerFile.fileName }
      : null,
    answerSheetImages: Array.isArray(p.answerSheetImages)
      ? p.answerSheetImages
          .filter((img) => img?.base64)
          .map((img, i) => ({
            base64: img.base64,
            name: img.name || `answer-sheet-${i + 1}.jpg`,
            mimeType: img.mimeType || 'image/jpeg',
          }))
      : [],
  })).filter((p) => p.examFile?.buffer || p.examText)

  if (!normalized.length) {
    const e = new Error('试卷内容为空，请上传试卷文件或提供试卷文本'); e.status = 400; throw e
  }
  return { userId: String(userId).trim(), subject, grade, normalized }
}
