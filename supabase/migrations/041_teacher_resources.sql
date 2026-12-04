-- 041: UGC 教研资源流转（上传/审核/下载分账）
--
-- 生态飞轮底座：老师上传资料 → 平台审核 → 用户花积分下载 → 作者得 80% / 平台抽 20%。
-- 兼容双环境（延续 039 结论）：
--   - 线上 DB_BACKEND=local，teacherapi 角色非表属主 → permissive RLS，数据隔离由应用层保证
--   - Supabase 云端 service_role → 绕过 RLS，无副作用
-- 幂等：CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS / DROP+CREATE POLICY，可重复执行。

-- 1. 资源主表
CREATE TABLE IF NOT EXISTS public.teacher_resources (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  uploader_id    TEXT NOT NULL,                       -- 上传者 user id（profiles.id / auth_accounts.id）
  title          TEXT NOT NULL,
  subject        TEXT NOT NULL DEFAULT '',            -- 学科：数学/物理/...
  grade          TEXT NOT NULL DEFAULT '',            -- 年级：高一/高二/高三
  school         TEXT NOT NULL DEFAULT '',            -- 学校（支持按学校名模糊搜索）
  tags           TEXT[] NOT NULL DEFAULT '{}',        -- 标签：教材/高考/知识点/专题
  file_type      TEXT NOT NULL DEFAULT '',            -- pdf/docx/doc/pptx/zip...
  file_url       TEXT NOT NULL DEFAULT '',            -- 原文件存储地址
  file_size      BIGINT NOT NULL DEFAULT 0,           -- 字节数
  preview_url    TEXT NOT NULL DEFAULT '',            -- 预览图地址
  price          INTEGER NOT NULL DEFAULT 0 CHECK (price >= 0),  -- 下载所需积分，0=免费
  status         TEXT NOT NULL DEFAULT 'pending',     -- pending|approved|rejected
  badge          TEXT NOT NULL DEFAULT '',            -- 精编|独家|（空）
  view_count     INTEGER NOT NULL DEFAULT 0,
  download_count INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_res_status_time
  ON public.teacher_resources (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_res_uploader
  ON public.teacher_resources (uploader_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_res_subject_grade
  ON public.teacher_resources (subject, grade);

COMMENT ON TABLE public.teacher_resources IS '教师 UGC 教研资源；status=pending 需审核后才能下载';
COMMENT ON COLUMN public.teacher_resources.price IS '下载所需积分，0 表示免费';
COMMENT ON COLUMN public.teacher_resources.status IS 'pending 待审 | approved 已上架 | rejected 已驳回';

ALTER TABLE public.teacher_resources ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "allow_local_app_teacher_resources" ON public.teacher_resources;
CREATE POLICY "allow_local_app_teacher_resources"
  ON public.teacher_resources FOR ALL
  USING (true) WITH CHECK (true);

-- 2. 下载记录：每次下载一条，既是 24h 防刷依据，也是下载量/分账对账来源
CREATE TABLE IF NOT EXISTS public.resource_downloads (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id   UUID NOT NULL REFERENCES public.teacher_resources(id) ON DELETE CASCADE,
  buyer_id      TEXT NOT NULL,
  seller_id     TEXT NOT NULL DEFAULT '',
  price         INTEGER NOT NULL DEFAULT 0,           -- 本次实际支付积分（重复下载=0）
  seller_share  INTEGER NOT NULL DEFAULT 0,           -- 作者分账（80%）
  platform_fee  INTEGER NOT NULL DEFAULT 0,           -- 平台抽成（20%）
  is_repeat     BOOLEAN NOT NULL DEFAULT false,       -- 是否 24h 内重复下载（不扣分）
  ref_id        TEXT NOT NULL DEFAULT '',             -- 前端幂等键
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_resdl_res_time
  ON public.resource_downloads (resource_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_resdl_buyer_res_time
  ON public.resource_downloads (buyer_id, resource_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resdl_ref
  ON public.resource_downloads (buyer_id, ref_id) WHERE ref_id <> '';

COMMENT ON TABLE public.resource_downloads IS '资源下载流水；is_repeat=true 为 24h 内重复下载，不扣分不分账';

ALTER TABLE public.resource_downloads ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "allow_local_app_resource_downloads" ON public.resource_downloads;
CREATE POLICY "allow_local_app_resource_downloads"
  ON public.resource_downloads FOR ALL
  USING (true) WITH CHECK (true);
