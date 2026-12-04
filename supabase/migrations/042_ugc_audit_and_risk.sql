-- 042: UGC AI 自动初审 + 免责留痕 + 管理员风控
--
-- 兼容双环境（延续 039/041 结论）：
--   - 线上 DB_BACKEND=local，teacherapi 角色非表属主 → ALTER 由 postgres 属主执行
--   - Supabase 云端 service_role → 同样可用
-- 幂等：全部 IF NOT EXISTS，可重复执行。

-- 1. 资源表：AI 审核态 / 驳回原因 / 免责协议留痕
ALTER TABLE public.teacher_resources
  ADD COLUMN IF NOT EXISTS audit_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS audit_reason TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS audit_model TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS license_accepted BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS license_text TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS license_accepted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_res_audit_status
  ON public.teacher_resources (audit_status, created_at DESC);

COMMENT ON COLUMN public.teacher_resources.status IS 'pending | ai_reviewing | approved | rejected_by_ai | rejected';
COMMENT ON COLUMN public.teacher_resources.audit_status IS 'pending | processing | pass | reject | manual';
COMMENT ON COLUMN public.teacher_resources.audit_reason IS 'AI 驳回原因 / 管理员驳回原因，前端我的空间展示';
COMMENT ON COLUMN public.teacher_resources.license_accepted IS '上传者是否强制勾选版权免责协议（后端留痕）';

-- 2. 下载流水：退款标记（一键驳回时全额退买家积分，幂等）
ALTER TABLE public.resource_downloads
  ADD COLUMN IF NOT EXISTS refunded BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_resdl_refunded
  ON public.resource_downloads (resource_id, refunded) WHERE refunded = false;

COMMENT ON COLUMN public.resource_downloads.refunded IS '资源被管理员驳回后买家积分是否已全额退还';

-- 3. 用户封禁（管理员风控）
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ban_reason TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_profiles_banned
  ON public.profiles (is_banned) WHERE is_banned = true;

COMMENT ON COLUMN public.profiles.is_banned IS '封禁后所有 API 返回 403，禁止登录与上传';
