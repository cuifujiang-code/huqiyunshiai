-- 题库合规最后防线：数据库层面硬拒绝任何 supabase 字眼写入
-- 即使应用代码被绕过，DB 也直接抛错，确保题库绝对不出现旧云端链接。
CREATE OR REPLACE FUNCTION hq_reject_supabase_in_questions()
RETURNS trigger AS $$
DECLARE
  hit_field text;
BEGIN
  hit_field := CASE
    WHEN NEW.content ILIKE '%supabase%' THEN 'content'
    WHEN NEW.options::text ILIKE '%supabase%' THEN 'options'
    WHEN NEW.analysis ILIKE '%supabase%' THEN 'analysis'
    ELSE NULL
  END;
  IF hit_field IS NOT NULL THEN
    RAISE EXCEPTION 'COMPLIANCE_REJECTED: 题目 % 含 supabase 字眼，禁止写入题库', hit_field;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_reject_supabase ON teacher_question_bank;
CREATE TRIGGER trg_reject_supabase
BEFORE INSERT OR UPDATE OF content, options, analysis
ON teacher_question_bank
FOR EACH ROW EXECUTE FUNCTION hq_reject_supabase_in_questions();

-- 事务内自测：违规写入必须被拦截，合法写入必须通过；随后 ROLLBACK 不留痕
BEGIN;
DO $$
DECLARE
  probe_id uuid;
  blocked boolean := false;
BEGIN
  SELECT id INTO probe_id FROM teacher_question_bank LIMIT 1;

  BEGIN
    UPDATE teacher_question_bank SET content = 'bad https://x.supabase.co/a.png' WHERE id = probe_id;
  EXCEPTION WHEN others THEN
    blocked := true;
    RAISE NOTICE 'TRIGGER_BLOCK_BAD_WRITE = % (%)', blocked, SQLERRM;
  END;

  IF NOT blocked THEN
    RAISE EXCEPTION 'SELFTEST_FAILED: 触发器未能拦截 supabase 写入';
  END IF;

  UPDATE teacher_question_bank SET content = content WHERE id = probe_id;
  RAISE NOTICE 'TRIGGER_ALLOW_CLEAN_WRITE = true';
END $$;
ROLLBACK;
