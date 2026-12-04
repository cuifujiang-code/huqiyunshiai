-- 1000 题样本验证：排除待清理题后检查健康度
-- 由 qa_sample_validate.py 生成 qa_dead_ids 临时表后执行
SELECT json_agg(t) FROM (
  SELECT id, content FROM teacher_question_bank
  WHERE COALESCE(is_dirty,false)=false AND COALESCE(is_invalid,false)=false
    AND id NOT IN (SELECT id FROM qa_dead_ids)
  ORDER BY random() LIMIT 1000
) t;
