-- 065 多智能体异步任务中枢（Orchestrator / Worker 分离）
-- 任何长耗时任务先落表再返回 taskId，前台零阻塞。
CREATE TABLE IF NOT EXISTS agent_tasks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id       text UNIQUE NOT NULL,
  owner_id      text NOT NULL,                 -- 发起人（auth_accounts.id），身份只认 token 反查
  task_type     text NOT NULL,                 -- parse_document_lossless / draw_geometry_ggb / generate_study_report / agent_run
  status        text NOT NULL DEFAULT 'pending', -- pending / processing / success / failed
  params_json   jsonb NOT NULL DEFAULT '{}'::jsonb,
  result_json   jsonb,
  result_path   text,                          -- 主产物绝对路径（JSON / PDF / GGB）
  progress      integer NOT NULL DEFAULT 0,
  message       text NOT NULL DEFAULT '任务已下发给对应部门',
  trace_id      text,
  worker_id     text,
  error_code    text,
  error_message text,
  started_at    timestamptz,
  finished_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_tasks_owner_created ON agent_tasks(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_status_created ON agent_tasks(status, created_at);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_type ON agent_tasks(task_type);

-- 高质量产物语料池：修正后的 Tiptap / GGB 模型等，未来私有微调的黄金语料。
-- 只有质量闸门通过的数据才写入，绝不入库错图/空壳。
CREATE TABLE IF NOT EXISTS agent_data_assets (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     text NOT NULL,
  task_id      text NOT NULL REFERENCES agent_tasks(task_id) ON DELETE CASCADE,
  kind         text NOT NULL,                  -- tiptap_lossless / ggb_dynamic / study_report / ...
  payload      jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_hash  text,                           -- 原文件 SHA256，便于去重与追溯
  quality_score real NOT NULL DEFAULT 0,
  audit_json   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assets_owner_kind ON agent_data_assets(owner_id, kind, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_asset_task_kind ON agent_data_assets(task_id, kind);
