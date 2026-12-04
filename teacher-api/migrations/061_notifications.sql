-- 061 全站异步通知中枢（系统底层活物化 · 任务二）
CREATE TABLE IF NOT EXISTS notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,                  -- 接收方（auth_accounts.id）
  type        text NOT NULL,                  -- remedy_request / assignment_pushed / risk_alert / system
  title       text NOT NULL,
  content     text NOT NULL,
  link        text,
  actor_id    uuid,                           -- 发起方（可空）
  ref_type    text,
  ref_id      text,
  is_read     boolean NOT NULL DEFAULT false,
  read_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notif_user_unread ON notifications(user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notif_ref ON notifications(ref_type, ref_id);

-- 幂等回执：同一业务事件同一接收人只生成一条（避免重试/重复触发刷屏）
CREATE UNIQUE INDEX IF NOT EXISTS uq_notif_dedupe
  ON notifications(user_id, ref_type, ref_id)
  WHERE ref_type IS NOT NULL AND ref_id IS NOT NULL;
