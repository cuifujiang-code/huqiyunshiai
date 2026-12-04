-- 058 · 绑定角色守卫 + 老师被误绑为学生脏数据清理
-- 权威库：本地 PostgreSQL teacherapi（线上 DB_BACKEND=local）
-- 目标：老师看板学生列表 100% 纯净；DB 层面杜绝角色错绑复发。

BEGIN;

-- ─── 0. 快照：被误当成学生的教师账号档案 ───
CREATE TEMP TABLE tmp_teacher_as_student ON COMMIT DROP AS
SELECT sp.id AS profile_id, sp.student_user_id AS user_id
FROM student_profiles sp
JOIN profiles p ON p.id = sp.student_user_id
WHERE p.role = 'teacher'
   OR EXISTS (SELECT 1 FROM auth_accounts a WHERE a.id = sp.student_user_id AND a.role = 'teacher');

-- ─── 1. 清理绑定关系（老师被绑成学生 / 老师被绑成家长的孩子） ───
DELETE FROM parent_student_bindings  WHERE student_profile_id IN (SELECT profile_id FROM tmp_teacher_as_student);
DELETE FROM teacher_student_bindings WHERE student_profile_id IN (SELECT profile_id FROM tmp_teacher_as_student);
DELETE FROM student_parent_bindings  WHERE student_id       IN (SELECT user_id FROM tmp_teacher_as_student);
DELETE FROM parent_binding           WHERE student_user_id::text IN (SELECT user_id::text FROM tmp_teacher_as_student);

-- ─── 2. 清理假学生档案及其派生数据（study_plans 等有 ON DELETE CASCADE） ───
DELETE FROM teacher_tasks          WHERE student_id IN (SELECT user_id FROM tmp_teacher_as_student);
DELETE FROM student_micro_papers   WHERE student_id IN (SELECT user_id FROM tmp_teacher_as_student);
DELETE FROM student_invite_codes   WHERE student_id IN (SELECT user_id FROM tmp_teacher_as_student);
DELETE FROM handouts               WHERE student_id IN (SELECT user_id::text FROM tmp_teacher_as_student);
DELETE FROM class_members          WHERE student_id IN (SELECT user_id::text FROM tmp_teacher_as_student);
DELETE FROM student_assignments    WHERE student_id IN (SELECT user_id::text FROM tmp_teacher_as_student);
DELETE FROM study_plans            WHERE student_id IN (SELECT profile_id FROM tmp_teacher_as_student);
DELETE FROM student_profiles       WHERE id          IN (SELECT profile_id FROM tmp_teacher_as_student);

-- ─── 3. DB 级守卫：教师账号不得成为学生档案 ───
CREATE OR REPLACE FUNCTION guard_no_teacher_as_student() RETURNS trigger AS $$
DECLARE v_role text;
BEGIN
  IF NEW.student_user_id IS NULL THEN RETURN NEW; END IF;
  SELECT role INTO v_role FROM profiles WHERE id = NEW.student_user_id;
  IF v_role IS NULL THEN
    SELECT role INTO v_role FROM auth_accounts WHERE id = NEW.student_user_id;
  END IF;
  IF v_role = 'teacher' THEN
    RAISE EXCEPTION 'ROLE_VIOLATION: 教师账号(%不能)作为学生建档', NEW.student_user_id;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_student_profile_role ON student_profiles;
CREATE TRIGGER trg_guard_student_profile_role
  BEFORE INSERT OR UPDATE OF student_user_id ON student_profiles
  FOR EACH ROW EXECUTE FUNCTION guard_no_teacher_as_student();

-- ─── 4. DB 级守卫：家长绑定里的孩子必须是真学生，且不能自绑 ───
CREATE OR REPLACE FUNCTION guard_parent_binding_role() RETURNS trigger AS $$
DECLARE v_role text; v_uid uuid;
BEGIN
  SELECT sp.student_user_id INTO v_uid FROM student_profiles sp WHERE sp.id = NEW.student_profile_id;
  IF v_uid IS NULL THEN RETURN NEW; END IF;
  IF v_uid = NEW.parent_user_id THEN
    RAISE EXCEPTION 'ROLE_VIOLATION: 不能把自己绑定为自己的孩子';
  END IF;
  SELECT role INTO v_role FROM profiles WHERE id = v_uid;
  IF v_role IS NULL THEN SELECT role INTO v_role FROM auth_accounts WHERE id = v_uid; END IF;
  IF COALESCE(v_role, 'student') = 'teacher' THEN
    RAISE EXCEPTION 'ROLE_VIOLATION: 教师账号不能被绑定为孩子';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_parent_binding_role ON parent_student_bindings;
CREATE TRIGGER trg_guard_parent_binding_role
  BEFORE INSERT OR UPDATE OF student_profile_id, parent_user_id ON parent_student_bindings
  FOR EACH ROW EXECUTE FUNCTION guard_parent_binding_role();

-- ─── 5. DB 级守卫：师生绑定里老师必须是老师，学生必须是学生 ───
CREATE OR REPLACE FUNCTION guard_teacher_binding_role() RETURNS trigger AS $$
DECLARE v_role text; v_student uuid;
BEGIN
  SELECT role INTO v_role FROM profiles WHERE id = NEW.teacher_id;
  IF v_role IS NULL THEN SELECT role INTO v_role FROM auth_accounts WHERE id = NEW.teacher_id; END IF;
  IF COALESCE(v_role, '') <> 'teacher' THEN
    RAISE EXCEPTION 'ROLE_VIOLATION: 非教师账号不能绑定为老师';
  END IF;
  SELECT sp.student_user_id INTO v_student FROM student_profiles sp WHERE sp.id = NEW.student_profile_id;
  IF v_student IS NULL THEN RETURN NEW; END IF;
  IF v_student = NEW.teacher_id THEN
    RAISE EXCEPTION 'ROLE_VIOLATION: 老师不能把自己绑定为自己的学生';
  END IF;
  SELECT role INTO v_role FROM profiles WHERE id = v_student;
  IF v_role IS NULL THEN SELECT role INTO v_role FROM auth_accounts WHERE id = v_student; END IF;
  IF COALESCE(v_role, 'student') = 'teacher' THEN
    RAISE EXCEPTION 'ROLE_VIOLATION: 教师账号不能被绑定为学生';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_teacher_binding_role ON teacher_student_bindings;
CREATE TRIGGER trg_guard_teacher_binding_role
  BEFORE INSERT OR UPDATE OF teacher_id, student_profile_id ON teacher_student_bindings
  FOR EACH ROW EXECUTE FUNCTION guard_teacher_binding_role();

COMMIT;

-- 验收查询（应无输出）
-- SELECT sp.id, sp.name, p.role FROM student_profiles sp JOIN profiles p ON p.id=sp.student_user_id WHERE p.role='teacher';
-- SELECT t.* FROM teacher_student_bindings t JOIN student_profiles sp ON sp.id=t.student_profile_id JOIN profiles p ON p.id=sp.student_user_id WHERE p.role='teacher';
