-- 候选：带图解答题（用于批量筛查真几何图，排除小黄人）
SELECT json_agg(t) FROM (
  SELECT id, content, options, answer, analysis, question_type, knowledge_point
  FROM teacher_question_bank
  WHERE is_dirty = false AND is_invalid = false AND visibility = 'public'
    AND question_type LIKE '%解答%'
    AND content ~* '<img'
    AND content LIKE '%如图%'
    AND analysis <> ''
    AND length(content) BETWEEN 60 AND 500
  ORDER BY md5(id::text)
  LIMIT 30
) t;
