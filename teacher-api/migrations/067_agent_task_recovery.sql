-- 067_agent_task_recovery.sql —— 任务落盘 + 重启恢复 + 中断标记（M1）
-- 目标：kill -9 / 进程重启后，processing 任务不再永久卡死：
--   · 未超过 max_attempts → 自动重新入队（attempt_count 在 claim 时递增）
--   · 超过上限         → 标记 failed + WORKER_INTERRUPTED + interrupt_reason

ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 2;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS heartbeat_at timestamptz;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS interrupted_at timestamptz;
ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS interrupt_reason text;

-- 存量 processing 行补心跳，避免迁移后立刻被误判
UPDATE agent_tasks
   SET heartbeat_at = COALESCE(heartbeat_at, started_at, updated_at)
 WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_agent_tasks_processing_hb
  ON agent_tasks(status, heartbeat_at);

-- Worker 存活表：重启后据此区分“已死进程的 processing”与“仍活着的工作者”
CREATE TABLE IF NOT EXISTS agent_worker_heartbeats (
  worker_id  text PRIMARY KEY,
  host       text,
  pid        integer,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_seen  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_worker_heartbeats_seen
  ON agent_worker_heartbeats(last_seen);
