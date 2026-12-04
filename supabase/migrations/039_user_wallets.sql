-- 039: Freemium 积分钱包 + 扣费流水（商业闭环底座）
--
-- 设计目标：注册送 100 积分 → 高算力动作扣费 → 充值加积分 → 全链路可追溯。
--
-- 兼容双环境（延续 034/036/037/038 结论）：
--   - 线上 DB_BACKEND=local，本地 PG teacherapi 角色非表属主 → 必须 permissive RLS
--   - Supabase 云端 service_role → 绕过 RLS，无副作用
--   数据隔离由应用层 user_id 过滤保证。
--
-- 幂等：CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS / DROP+CREATE POLICY，可重复执行。

-- 1. 用户钱包（一用户一行）
CREATE TABLE IF NOT EXISTS public.user_wallets (
  user_id              TEXT PRIMARY KEY,                    -- profiles.id / auth_accounts.id
  balance              INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  total_earned         INTEGER NOT NULL DEFAULT 0,          -- 累计获得（含注册赠送/充值）
  total_spent          INTEGER NOT NULL DEFAULT 0,          -- 累计消耗
  membership_tier      TEXT NOT NULL DEFAULT 'free',        -- free|experience|teacher_monthly|institution
  membership_expires_at TIMESTAMPTZ,                        -- 月卡到期时间；null=非月卡
  signup_bonus_granted BOOLEAN NOT NULL DEFAULT false,      -- 注册赠送幂等标记
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_wallets_tier
  ON public.user_wallets (membership_tier);

COMMENT ON TABLE public.user_wallets IS 'Freemium 用户积分钱包；余额永不为负';
COMMENT ON COLUMN public.user_wallets.membership_tier IS '会员档位：teacher_monthly 享基础组卷免费';

ALTER TABLE public.user_wallets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "deny_direct_user_wallets" ON public.user_wallets;
DROP POLICY IF EXISTS "allow_local_app_user_wallets" ON public.user_wallets;
CREATE POLICY "allow_local_app_user_wallets"
  ON public.user_wallets FOR ALL
  USING (true) WITH CHECK (true);

-- 2. 积分流水（每笔收支一条，含 0 额免费记录）
CREATE TABLE IF NOT EXISTS public.quota_transactions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        TEXT NOT NULL,
  action         TEXT NOT NULL,          -- signup_bonus|recharge|paper_deep_analysis|book_smart_generate|exam_build_docx|paper_download_single|paper_download_bundle|free_exam
  amount         INTEGER NOT NULL,       -- >0 收入；<0 支出；=0 免费/权益记录
  balance_after  INTEGER NOT NULL,       -- 该笔完成后余额，便于对账
  ref_id         TEXT NOT NULL DEFAULT '',-- 幂等键（订单号/业务请求 ID）；空串表示不校验幂等
  note           TEXT NOT NULL DEFAULT '',-- 人可读说明，展示在「积分明细」
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quota_tx_user_time
  ON public.quota_transactions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_quota_tx_action
  ON public.quota_transactions (action, created_at DESC);
-- 同一用户同一业务请求只记一次账（防止前端重复点击/回调重试导致重复扣费）
CREATE UNIQUE INDEX IF NOT EXISTS idx_quota_tx_ref
  ON public.quota_transactions (user_id, ref_id) WHERE ref_id <> '';

COMMENT ON TABLE public.quota_transactions IS '积分流水；amount 正=收入 负=支出 0=免费权益';
COMMENT ON COLUMN public.quota_transactions.ref_id IS '幂等键：订单号或业务请求ID';

ALTER TABLE public.quota_transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "deny_direct_quota_transactions" ON public.quota_transactions;
DROP POLICY IF EXISTS "allow_local_app_quota_transactions" ON public.quota_transactions;
CREATE POLICY "allow_local_app_quota_transactions"
  ON public.quota_transactions FOR ALL
  USING (true) WITH CHECK (true);
