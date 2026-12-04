-- 找真正带原生白底几何图的解答题（排除 sb_ 迁移图与无解析题）
SELECT json_agg(t) FROM (
  SELECT id, content, options, answer, analysis, question_type, knowledge_point
  FROM teacher_question_bank
  WHERE is_dirty = false AND is_invalid = false AND visibility = 'public'
    AND question_type LIKE '%解答%'
    AND content ~* '<img'
    AND content NOT LIKE '%/sb_%'
    AND analysis <> ''
    AND length(content) BETWEEN 60 AND 600
    AND (content LIKE '%棱%' OR content LIKE '%正方体%' OR content LIKE '%如图%')
  ORDER BY md5(id::text)
  LIMIT 8
) t;
