-- 044 · 会员额度流水 / 会员开通流水（纯 PostgreSQL 原生，无 Supabase 依赖）
--
-- 执行（国内服务器本地库）：
--   sudo -u postgres psql -d teacherapi -f /tmp/044_membership_quota_ledger.sql
--
-- 本文件不使用 Supabase 迁移框架、不依赖 auth.uid()、不启用 RLS：
-- 线上 DB_BACKEND=local，应用通过 pg 直连本地 PostgreSQL，权限在应用层按身份强制过滤。

-- 1. 会员主表兜底（若 014 已建则本语句为空操作）
CREATE TABLE IF NOT EXISTS user_memberships (
  user_id                   TEXT PRIMARY KEY,
  membership_type           TEXT NOT NULL DEFAULT 'free'
    CHECK (membership_type IN ('free', 'teacher_monthly', 'teacher_yearly', 'student_per_use', 'student_yearly')),
  expires_at                TIMESTAMPTZ,
  subscription_start        TIMESTAMPTZ,
  per_use_diagnosis_credits INT NOT NULL DEFAULT 0,
  has_used_free_diagnosis   BOOLEAN NOT NULL DEFAULT false,
  exam_generations_used     INT NOT NULL DEFAULT 0,
  diagnosis_used            INT NOT NULL DEFAULT 0,
  last_usage_reset_month    TEXT,
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. 额度扣减/冲正流水：同一 (user_id, ref_id) 只能有一条
CREATE TABLE IF NOT EXISTS membership_quota_ledger (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('exam', 'diagnosis')),
  delta      INTEGER NOT NULL CHECK (delta IN (1, -1)),
  ref_id     TEXT NOT NULL,
  meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, ref_id)
);

CREATE INDEX IF NOT EXISTS idx_membership_quota_ledger_user
  ON membership_quota_ledger (user_id, created_at DESC);

-- 3. 支付验签成功后的会员开通流水：同一订单只能开通一次，绝不因重复回调续期两次
CREATE TABLE IF NOT EXISTS membership_grants (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    TEXT NOT NULL,
  plan_id    TEXT NOT NULL,
  ref_id     TEXT NOT NULL,
  meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, ref_id)
);

CREATE INDEX IF NOT EXISTS idx_membership_grants_user
  ON membership_grants (user_id, created_at DESC);

COMMENT ON TABLE membership_quota_ledger IS '会员额度流水；扣减 delta=1，冲正 delta=-1，meta 保存扣减前快照';
COMMENT ON TABLE membership_grants IS '会员开通流水；仅支付回调验签成功后由后端写入，ref_id=membership:<orderNo>';

-- 4. 应用角色授权（本地 PG 的 teacherapi 角色非表属主，必须显式授权）
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'teacherapi') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON user_memberships TO teacherapi;
    GRANT SELECT, INSERT, UPDATE, DELETE ON membership_quota_ledger TO teacherapi;
    GRANT SELECT, INSERT, UPDATE, DELETE ON membership_grants TO teacherapi;
  END IF;
END $$;
