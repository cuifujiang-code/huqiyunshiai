-- 066_agent_memory_unique.sql —— 记忆库去重与 UPSERT 支撑（2026-12-04 P0）
-- 背景：同一道题反复成功会不断 INSERT 重复行，导致记忆库膨胀、旧参数被反复召回。
-- 方案：先物理去重（保留最新一条），再建 (task_type, problem_signature) 唯一索引，
--       saveMemory 改为 ON CONFLICT DO UPDATE。

-- ① 去重：同 task_type + problem_signature 只留最新（created_at 最大；并列时留 id 最大）
DELETE FROM agent_memory a
USING agent_memory b
WHERE a.task_type = b.task_type
  AND a.problem_signature IS NOT NULL
  AND a.problem_signature = b.problem_signature
  AND (
    a.created_at < b.created_at
    OR (a.created_at = b.created_at AND a.id < b.id)
  );

-- ② 唯一索引（problem_signature 为 NULL 的行 PG 视为互不相同，不影响）
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_memory_type_sig
  ON agent_memory (task_type, problem_signature);
