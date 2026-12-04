-- 064_agent_memory.sql —— 终身学习记忆库（pgvector）
-- 每次成功解决难题，封装「题目签名 + 成功参数 + 向量」；下次同类题先检索复用。

CREATE TABLE IF NOT EXISTS agent_memory (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_type text NOT NULL,                    -- parse | layout | draw
  problem_signature text,                     -- 题目指纹（去噪文本）
  problem_text text,                          -- 原始题干（截断）
  solution_params jsonb NOT NULL DEFAULT '{}'::jsonb,  -- 成功参数（geometry_constraints / layout / 修复策略）
  quality_score numeric DEFAULT 1.0,
  reuse_count integer DEFAULT 0,
  embedding vector(512),                      -- 确定性 n-gram 向量（L2 归一化）
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_memory_type ON agent_memory(task_type);
CREATE INDEX IF NOT EXISTS idx_agent_memory_embedding
  ON agent_memory USING ivfflat (embedding vector_cosine_ops) WITH (lists = 10);
