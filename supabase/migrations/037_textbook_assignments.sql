-- 037: 教辅书分发闭环 —— 老师发布讲义 → 学生领取 → 在线练习 → 错题归集
--
-- 背景：教辅书工坊生成的 TextbookDoc（textbook_docs 表）需要一个「分发」中间层，
--   把老师书稿与学生关联起来。当前产品尚无师生绑定关系，采用「分享码 + 学生领取」的
--   轻量模式：老师发布时生成一条 student_id='' 的模板记录 + share_code；
--   学生打开链接输入学号领取时，插入一条 student_id=真实ID 的记录（共享同一 share_code）。
--
-- 关联设计：
--   student_assignments.task_id  → textbook_docs.task_id（书稿本体，含完整 JSON）
--   student_assignments.share_code 同一书稿的所有记录共用（模板 + 各学生领取行）
--   UNIQUE(task_id, student_id) 防止同一学生重复领取同一讲义
--
-- 兼容双环境（延续 034/036 结论）：
--   - 本地 PG（teacherapi 角色非表属主）→ permissive 策略，否则 INSERT 被 WITH CHECK 拒绝
--   - Supabase 云端 service_role → 绕过 RLS，无副作用
--   数据隔离由应用层 teacher_id / student_id 过滤保证。
--
-- 幂等：CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS / DROP+CREATE POLICY，可重复执行。

-- 1. 书稿表加发布状态字段（不动原有 036 的 RLS 策略）
ALTER TABLE public.textbook_docs
  ADD COLUMN IF NOT EXISTS publish_status TEXT NOT NULL DEFAULT 'unpublished',  -- unpublished|published|revoked
  ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS share_code TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_textbook_docs_share_code
  ON public.textbook_docs (share_code);

COMMENT ON COLUMN public.textbook_docs.publish_status IS '发布状态：unpublished 未发布 / published 已发布 / revoked 已撤回';
COMMENT ON COLUMN public.textbook_docs.share_code IS '学生端分享码，与 student_assignments.share_code 一致';

-- 2. 分发关联表
CREATE TABLE IF NOT EXISTS public.student_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id TEXT NOT NULL,                          -- → textbook_docs.task_id
  teacher_id TEXT NOT NULL DEFAULT '',
  student_id TEXT NOT NULL DEFAULT '',            -- ''=老师发布模板；非空=学生已领取
  share_code TEXT NOT NULL,                       -- 分享码（同书稿共用）
  class_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '数学',
  grade TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',          -- active|revoked
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (task_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_student_assignments_student
  ON public.student_assignments (student_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_student_assignments_share_code
  ON public.student_assignments (share_code);
CREATE INDEX IF NOT EXISTS idx_student_assignments_teacher
  ON public.student_assignments (teacher_id, created_at DESC);

COMMENT ON TABLE public.student_assignments IS '教辅书分发：老师发布讲义 + 学生领取记录（share_code 关联 textbook_docs）';
COMMENT ON COLUMN public.student_assignments.student_id IS '空串=发布模板，非空=该学生已领取此讲义';
COMMENT ON COLUMN public.student_assignments.share_code IS '分享码，学生通过 /student/handout/:code 领取';

ALTER TABLE public.student_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "deny_direct_student_assignments" ON public.student_assignments;
DROP POLICY IF EXISTS "allow_local_app_student_assignments" ON public.student_assignments;
CREATE POLICY "allow_local_app_student_assignments"
  ON public.student_assignments FOR ALL
  USING (true) WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
