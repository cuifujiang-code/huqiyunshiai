-- 060 政策与规则知识库（系统底层活物化 · 任务一）
-- 轻量级 RAG：官方政策分片 + 结构化选科硬约束，零外部向量服务依赖。
-- pgvector 在本服务器不可用（pg_available_extensions 无 vector），
-- 因此采用「标签 + 关键词 + 结构化必选科目」的确定性检索，避免引入 embedding API。

CREATE TABLE IF NOT EXISTS policy_knowledge (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category      text NOT NULL,                 -- rule / timeline / major_requirement
  title         text NOT NULL,
  content       text NOT NULL,
  source_url    text,
  cohort        text NOT NULL DEFAULT '2027+',
  province      text NOT NULL DEFAULT '浙江',
  school        text,
  major         text,
  required_subjects text[] NOT NULL DEFAULT '{}',  -- 官方要求的必选科目（空=不提科目要求）
  tags          text[] NOT NULL DEFAULT '{}',
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash  text NOT NULL UNIQUE,
  crawled_at    timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_policy_category ON policy_knowledge(category);
CREATE INDEX IF NOT EXISTS idx_policy_school_major ON policy_knowledge(school, major);
CREATE INDEX IF NOT EXISTS idx_policy_tags ON policy_knowledge USING gin(tags);
CREATE INDEX IF NOT EXISTS idx_policy_subjects ON policy_knowledge USING gin(required_subjects);

CREATE TABLE IF NOT EXISTS policy_crawl_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_url    text NOT NULL,
  category      text NOT NULL,
  chunks        integer NOT NULL DEFAULT 0,
  status        text NOT NULL,                 -- ok / failed
  error         text,
  crawled_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS policy_validation_log (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid,
  school        text,
  major         text,
  selected_subjects text[] NOT NULL DEFAULT '{}',
  required_subjects text[] NOT NULL DEFAULT '{}',
  violations    jsonb NOT NULL DEFAULT '[]'::jsonb,
  action        text NOT NULL,                 -- pass / rewritten / fallback
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_policy_validation_user ON policy_validation_log(user_id, created_at DESC);
