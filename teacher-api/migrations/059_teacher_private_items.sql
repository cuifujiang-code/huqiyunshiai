-- 059 · 教师私有资源库（私有题 / 我的卷子）
-- 目标：工作台编辑的题与卷子可沉淀为教师自己的数据资产，并可分发给学生。

CREATE TABLE IF NOT EXISTS teacher_private_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id   uuid NOT NULL,
  kind         text NOT NULL DEFAULT 'question' CHECK (kind IN ('question','paper')),
  title        text NOT NULL,
  content_html text NOT NULL DEFAULT '',
  questions    jsonb NOT NULL DEFAULT '[]'::jsonb,
  meta         jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_qid   text,
  subject      text NOT NULL DEFAULT '数学',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tpi_teacher_kind_created
  ON teacher_private_items (teacher_id, kind, created_at DESC);

CREATE OR REPLACE FUNCTION touch_teacher_private_items() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_touch_teacher_private_items ON teacher_private_items;
CREATE TRIGGER trg_touch_teacher_private_items
  BEFORE UPDATE ON teacher_private_items
  FOR EACH ROW EXECUTE FUNCTION touch_teacher_private_items();

-- 老师身份守卫：不允许教师账号作为学生写入错题/作业相关表（与 058 一致的第二道防线）
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'reject_teacher_as_student') THEN
    CREATE FUNCTION reject_teacher_as_student() RETURNS trigger AS $fn$
    DECLARE bad boolean;
    BEGIN
      SELECT EXISTS (
        SELECT 1 FROM profiles p WHERE p.id = NEW.student_id AND p.role = 'teacher'
      ) INTO bad;
      IF bad THEN RAISE EXCEPTION 'ROLE_VIOLATION: 教师账号不能作为学生'; END IF;
      RETURN NEW;
    END;
    $fn$ LANGUAGE plpgsql;
  END IF;
END $$;
