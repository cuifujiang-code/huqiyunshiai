-- 立体几何综合题：带图 + 复杂公式 + 带解析
SELECT json_agg(t) FROM (
  SELECT id, content, options, answer, analysis, question_type, knowledge_point
  FROM teacher_question_bank
  WHERE is_dirty = false AND is_invalid = false AND visibility = 'public'
    AND question_type LIKE '%解答%'
    AND content ~* '<img'
    AND (content LIKE '%棱%' OR content LIKE '%正方体%')
    AND analysis <> ''
    AND length(content) BETWEEN 60 AND 900
  ORDER BY md5(id::text)
  LIMIT 2
) t;
