-- 053 · 家长-学生绑定关系
-- 家长是独立 C 端用户，通过绑定关系访问自己孩子的数据，物理隔离
CREATE TABLE IF NOT EXISTS parent_student_bindings (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_user_id     uuid NOT NULL,                -- auth_accounts.id（role=parent）
  student_profile_id uuid NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,
  bind_status        text NOT NULL DEFAULT 'active', -- pending | active | revoked
  bind_method        text DEFAULT 'manual',          -- manual | phone | code
  relation           text DEFAULT '家长',
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (parent_user_id, student_profile_id)
);

CREATE INDEX IF NOT EXISTS idx_bindings_parent
  ON parent_student_bindings (parent_user_id, bind_status);
CREATE INDEX IF NOT EXISTS idx_bindings_student
  ON parent_student_bindings (student_profile_id, bind_status);

DROP TRIGGER IF EXISTS trg_touch_bindings ON parent_student_bindings;
CREATE TRIGGER trg_touch_bindings
  BEFORE UPDATE ON parent_student_bindings
  FOR EACH ROW EXECUTE FUNCTION touch_study_plan_updated_at();
