-- 灰度样本：复杂立体几何 / 函数图象 / 多解法（只读）
SELECT
  id,
  COALESCE(grade, ''),
  COALESCE(difficulty, ''),
  COALESCE(knowledge_point, ''),
  COALESCE(source, ''),
  left(regexp_replace(COALESCE(content, ''), '<[^>]+>', '', 'g'), 260),
  left(regexp_replace(COALESCE(analysis, ''), '<[^>]+>', '', 'g'), 120)
FROM teacher_question_bank
WHERE subject = '数学'
  AND COALESCE(is_dirty, false) = false
  AND COALESCE(is_invalid, false) = false
  AND length(trim(COALESCE(content, ''))) > 40
  AND (
    content ~ '正方体|棱柱|棱锥|空间直角坐标系|二面角|外接球|正六边形'
    OR content ~ '函数图象|函数图像|导函数|曲线.*交点'
    OR analysis ~ '法一|法二|解法一|解法二'
  )
ORDER BY random()
LIMIT 20;
