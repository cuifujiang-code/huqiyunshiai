-- 组卷验收题目：解答题 2 道（带图+公式）
SELECT json_agg(t) FROM (
  SELECT id, content, options, answer, analysis, question_type, knowledge_point
  FROM teacher_question_bank
  WHERE is_dirty = false AND is_invalid = false AND visibility = 'public'
    AND question_type LIKE '%解答%'
    AND content ~* '<img'
    AND length(content) BETWEEN 60 AND 600
    AND content NOT LIKE '%本题共%'
    AND content NOT LIKE '%解答题(%'
    AND content LIKE '%\frac%'
    AND analysis <> ''
  ORDER BY md5(id::text)
  LIMIT 2
) t;
