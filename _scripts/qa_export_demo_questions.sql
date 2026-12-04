-- 组卷验收题目：选择题 3 道（公式+四选项）
SELECT json_agg(t) FROM (
  SELECT id, content, options, answer, analysis, question_type, knowledge_point
  FROM teacher_question_bank
  WHERE is_dirty = false AND is_invalid = false AND visibility = 'public'
    AND question_type LIKE '%选择%'
    AND jsonb_array_length(options) BETWEEN 4 AND 6
    AND length(content) BETWEEN 30 AND 400
    AND content NOT LIKE '%本题共%'
    AND content NOT LIKE '%选择题(%'
    AND content LIKE '%$%'
  ORDER BY md5(id::text)
  LIMIT 3
) t;
