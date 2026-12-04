-- 040: 注册引导信息落库（老师学校/学科，学生年级/选科，家长显示名）
-- 兼容线上本地 PG：ALTER TABLE 由 postgres 属主执行，无需 RLS 变更。
-- 幂等：ADD COLUMN IF NOT EXISTS，可重复执行。

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS school TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS subject TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS grade TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS display_name TEXT NOT NULL DEFAULT '';

COMMENT ON COLUMN public.profiles.school IS '老师所在学校（注册引导填写，用于校情画像）';
COMMENT ON COLUMN public.profiles.subject IS '任教学科 / 学生主攻学科';
COMMENT ON COLUMN public.profiles.grade IS '年级（如 高一 / 高三）';
COMMENT ON COLUMN public.profiles.display_name IS '用户昵称（老师/学生/家长）';
