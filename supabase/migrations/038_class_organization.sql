-- 038: To B 班级组织架构 —— 老师建班 → 学生入班 → 班级定向分发 → 班级维度学情
--
-- 背景：037 的「分享码 + 领取」是个体老师轻量模式，无师生绑定。本迁移补上真正的
--   班级组织：老师创建班级，学生凭邀请码（需审批）或免审批链接加入，形成 class_members
--   关系。讲义可分发的某个班级，发布时为该班每个成员物化一条领取行。
--
-- 关联设计（兼容 supabaseLocal.js 无 join/.in()，全部应用层关联，无数据库外键）：
--   classes.teacher_id          → profiles.id（老师，宽松 TEXT，不加 FK）
--   class_members.class_id      → classes.id
--   class_members.student_id    → profiles.id（学生，宽松 TEXT）
--   student_assignments.class_id → classes.id（空串=公开分享码分发）
--   UNIQUE(class_id, student_id) 防重复入班；UNIQUE(task_id, student_id) 防重复领取（037）
--
-- 入班模式：
--   - 邀请码 join_code：学生输入 → class_members(status=pending, source=code) → 老师审批 active
--   - 免审批链接 link_token：学生点开 → class_members(status=active, source=link) 直接入班
--
-- 兼容双环境（延续 034/036/037 结论）：
--   - 本地 PG（teacherapi 角色非表属主）→ permissive 策略，否则 INSERT 被 WITH CHECK 拒绝
--   - Supabase 云端 service_role → 绕过 RLS，无副作用
--   数据隔离由应用层 teacher_id / student_id 过滤保证。
--
-- 幂等：CREATE TABLE IF NOT EXISTS / ADD COLUMN IF NOT EXISTS / DROP+CREATE POLICY，可重复执行。

-- 1. 班级主表
CREATE TABLE IF NOT EXISTS public.classes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id TEXT NOT NULL DEFAULT '',              -- 创建老师 profiles.id
  name TEXT NOT NULL DEFAULT '',                    -- 班级名，如「高三(1)班」
  grade TEXT NOT NULL DEFAULT '',                   -- 年级
  subject TEXT NOT NULL DEFAULT '数学',
  join_code TEXT NOT NULL DEFAULT '',               -- 6 位邀请码（去混淆字符集），学生输入需审批
  link_token TEXT NOT NULL DEFAULT '',              -- 32 位随机 token，免审批链接用
  status TEXT NOT NULL DEFAULT 'active',            -- active|archived
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (teacher_id, name),
  UNIQUE (join_code),
  UNIQUE (link_token)
);

CREATE INDEX IF NOT EXISTS idx_classes_teacher
  ON public.classes (teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_classes_join_code
  ON public.classes (join_code);
CREATE INDEX IF NOT EXISTS idx_classes_link_token
  ON public.classes (link_token);

COMMENT ON TABLE public.classes IS 'To B 班级组织：老师建班，邀请码/免审批链接两种入班方式';
COMMENT ON COLUMN public.classes.join_code IS '邀请码，学生输入后需老师审批入班';
COMMENT ON COLUMN public.classes.link_token IS '免审批链接 token，点开即自动入班';

ALTER TABLE public.classes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "deny_direct_classes" ON public.classes;
DROP POLICY IF EXISTS "allow_local_app_classes" ON public.classes;
CREATE POLICY "allow_local_app_classes"
  ON public.classes FOR ALL
  USING (true) WITH CHECK (true);

-- 2. 班级成员表
CREATE TABLE IF NOT EXISTS public.class_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id TEXT NOT NULL,                           -- → classes.id
  student_id TEXT NOT NULL,                         -- → profiles.id（宽松 TEXT）
  role TEXT NOT NULL DEFAULT 'student',             -- student|assistant（班委预留）
  status TEXT NOT NULL DEFAULT 'pending',           -- pending 申请中|active 已入班|removed 已移出
  source TEXT NOT NULL DEFAULT 'code',              -- code 邀请码|link 免审批链接
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (class_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_class_members_class
  ON public.class_members (class_id, status, joined_at DESC);
CREATE INDEX IF NOT EXISTS idx_class_members_student
  ON public.class_members (student_id, status);

COMMENT ON TABLE public.class_members IS '班级成员关系：学生凭邀请码（pending）或免审批链接（active）入班';
COMMENT ON COLUMN public.class_members.status IS 'pending 待审批|active 已入班|removed 已移出（保留历史记录，停止新分发）';
COMMENT ON COLUMN public.class_members.source IS 'code 邀请码申请|link 免审批链接';

ALTER TABLE public.class_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "deny_direct_class_members" ON public.class_members;
DROP POLICY IF EXISTS "allow_local_app_class_members" ON public.class_members;
CREATE POLICY "allow_local_app_class_members"
  ON public.class_members FOR ALL
  USING (true) WITH CHECK (true);

-- 3. 分发表加班级与完成度字段（支撑定向分发 + 讲义完成率）
ALTER TABLE public.student_assignments
  ADD COLUMN IF NOT EXISTS class_id TEXT NOT NULL DEFAULT '',        -- 空=公开分享码；非空=班级定向
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ,                -- 首次提交作答时间
  ADD COLUMN IF NOT EXISTS correct_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wrong_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_student_assignments_class
  ON public.student_assignments (class_id, task_id);

COMMENT ON COLUMN public.student_assignments.class_id IS '班级定向分发目标 classes.id；空串=公开分享码分发';
COMMENT ON COLUMN public.student_assignments.submitted_at IS '学生首次提交作答时间，NULL=未做';
COMMENT ON COLUMN public.student_assignments.correct_count IS '最近一次提交答对题数（讲义完成率统计）';

NOTIFY pgrst, 'reload schema';
