-- 题库净化 · 第三步：物理隔离（可回滚）
-- 策略：先归档到 teacher_question_bank_dead，再从活跃表删除。
-- 前提：qa_dead_ids 临时表已由 qa_death_sentence.py 生成；公式抢救已在 qa_rescue 阶段完成。

BEGIN;

-- ① 建废弃表（若不存在），结构与主表兼容 + 保留死因
CREATE TABLE IF NOT EXISTS teacher_question_bank_dead (
  LIKE teacher_question_bank INCLUDING ALL,
  dead_reason TEXT,
  archived_at TIMESTAMPTZ DEFAULT NOW()
);

-- ② 归档（幂等）
INSERT INTO teacher_question_bank_dead (
  SELECT t.*,
    'QA_DEATH_SENTENCE' AS dead_reason,
    NOW() AS archived_at
  FROM teacher_question_bank t
  WHERE t.id IN (SELECT id FROM qa_dead_ids)
)
ON CONFLICT (id) DO NOTHING;

-- ③ 从活跃表物理删除
DELETE FROM teacher_question_bank WHERE id IN (SELECT id FROM qa_dead_ids);

COMMIT;

-- ④ 验收统计
SELECT 'dead_archived', count(*)::text FROM teacher_question_bank_dead;
SELECT 'active_remaining', count(*)::text FROM teacher_question_bank;
