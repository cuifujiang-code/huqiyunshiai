-- 054 · 老师待办中心（家长补救申请等）
CREATE TABLE IF NOT EXISTS teacher_tasks (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id           uuid NOT NULL,
  student_id           uuid REFERENCES student_profiles(id) ON DELETE CASCADE,
  parent_user_id       uuid,
  task_type            text NOT NULL,          -- remedy_review | ...
  title                text NOT NULL,
  detail               jsonb NOT NULL DEFAULT '{}'::jsonb,
  related_plan_node_id uuid REFERENCES plan_nodes(id) ON DELETE SET NULL,
  status               text NOT NULL DEFAULT 'pending', -- pending | done | rejected
  handled_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_teacher_tasks_pending
  ON teacher_tasks (teacher_id, status, created_at DESC);
