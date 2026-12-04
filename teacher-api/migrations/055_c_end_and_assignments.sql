-- 055 · C 端自助体系：老师-学生绑定 + 学生作业
-- 核心：家长码由「学生」生成（不是老师），老师绑定是附加关系

-- ① 老师-学生绑定（附加关系，学生不依赖老师也能用）
CREATE TABLE IF NOT EXISTS teacher_student_bindings (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id         uuid NOT NULL,
  student_profile_id uuid NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  bind_status        text NOT NULL DEFAULT 'active',
  bind_method        text DEFAULT 'invite_code',   -- invite_code | manual
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (teacher_id, student_profile_id)
);

CREATE INDEX IF NOT EXISTS idx_tsb_teacher ON teacher_student_bindings (teacher_id, bind_status);
CREATE INDEX IF NOT EXISTS idx_tsb_student ON teacher_student_bindings (student_profile_id, bind_status);

-- ② 学生作业（老师推送微卷 / 系统自动巩固卷）
CREATE TABLE IF NOT EXISTS student_assignments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id      uuid NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  source          text NOT NULL DEFAULT 'teacher_remedy', -- teacher_remedy | auto_remedy | manual
  title           text NOT NULL,
  subject         text DEFAULT '数学',
  questions       jsonb NOT NULL DEFAULT '[]'::jsonb,
  pdf_url         text,
  related_node_id uuid REFERENCES plan_nodes(id) ON DELETE SET NULL,
  from_teacher_id uuid,
  status          text NOT NULL DEFAULT 'pending',  -- pending | in_progress | submitted | reviewed
  answer_sheet    jsonb NOT NULL DEFAULT '{}'::jsonb,
  due_at          timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assignments_student
  ON student_assignments (student_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_touch_assignments ON student_assignments;
CREATE TRIGGER trg_touch_assignments
  BEFORE UPDATE ON student_assignments
  FOR EACH ROW EXECUTE FUNCTION touch_study_plan_updated_at();

-- ③ 学生档案补：自助建档标记 + 家长邀请码（复用 bind_code，但语义改为学生生成）
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS self_created boolean NOT NULL DEFAULT false;
