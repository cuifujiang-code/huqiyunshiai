-- 052 · 题库筛选项预计算表
-- filter-options 要跑 5 个全表聚合（实测 7.7 秒），改为定时预计算 + 读单行 JSON（毫秒级）
CREATE TABLE IF NOT EXISTS question_filter_options (
  id           int PRIMARY KEY DEFAULT 1,
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  refreshed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT question_filter_options_single_row CHECK (id = 1)
);

INSERT INTO question_filter_options (id, payload)
VALUES (1, '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;
