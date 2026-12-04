-- ============================================================================
-- 迁移 043：题库第三方水印脏数据清洗（学科网 / zxxk / 菁优网 / 百度文库…）
--
-- 背景：早期批量导入的题库里混入了带第三方平台页脚/水印的解析与答案，
--       老师组卷或导出讲义时会把盗版标识带出去。
--
-- 策略（双保险，且不影响现有 20+ 处查询代码）：
--   1) 给 teacher_question_bank 增加 is_invalid 标记列（默认 false）
--   2) 命中平台关键词的题目先写入归档表 teacher_question_bank_invalid
--      （保留完整行 + invalid_reason + archived_at，可回滚）
--   3) 在活跃表中标记为 is_invalid=true 后移出（DELETE）
--      → 所有现有查询（含 supabaseLocal 简化 shim）天然不再看到这些题
--
-- 注意：不使用泛化的 'www.' 关键词——英语阅读理解的正文里大量出现 www.xxx，
--       误伤会让正常题目消失。只匹配已知第三方教育平台域名/名称。
-- ============================================================================

BEGIN;

ALTER TABLE teacher_question_bank
  ADD COLUMN IF NOT EXISTS is_invalid BOOLEAN NOT NULL DEFAULT false;

-- 归档表：结构与活跃表一致，额外保留清洗原因与时间
CREATE TABLE IF NOT EXISTS teacher_question_bank_invalid (
  LIKE teacher_question_bank INCLUDING DEFAULTS INCLUDING STORAGE
);
ALTER TABLE teacher_question_bank_invalid
  ADD COLUMN IF NOT EXISTS invalid_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE teacher_question_bank_invalid
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS idx_tqb_invalid_id
  ON teacher_question_bank_invalid (id);

-- 命中规则：题干 / 解析 / 答案任一包含第三方平台标识
CREATE TEMP TABLE _dirty_hits ON COMMIT DROP AS
SELECT
  q.id,
  concat_ws('；',
    CASE WHEN q.content  ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)'
         THEN '题干含第三方平台标识' END,
    CASE WHEN q.analysis ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)'
         THEN '解析含第三方平台标识' END,
    CASE WHEN q.answer   ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)'
         THEN '答案含第三方平台标识' END
  ) AS reason
FROM teacher_question_bank q
WHERE q.content  ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)'
   OR q.analysis ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)'
   OR q.answer   ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)';

-- 先把完整行归档（ON CONFLICT 保证重复执行幂等）
INSERT INTO teacher_question_bank_invalid
SELECT q.*, h.reason, NOW()
FROM teacher_question_bank q
JOIN _dirty_hits h ON h.id = q.id
ON CONFLICT (id) DO NOTHING;

-- 再标记 + 移出活跃表
UPDATE teacher_question_bank q
SET is_invalid = true
FROM _dirty_hits h
WHERE q.id = h.id;

DELETE FROM teacher_question_bank q
USING _dirty_hits h
WHERE q.id = h.id;

-- 防复发：后续任何 INSERT / UPDATE 若带入第三方平台标识，直接归档并拒绝入活跃表
CREATE OR REPLACE FUNCTION tg_guard_dirty_question() RETURNS TRIGGER AS $$
DECLARE
  reason TEXT;
BEGIN
  reason := concat_ws('；',
    CASE WHEN NEW.content  ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)'
         THEN '题干含第三方平台标识' END,
    CASE WHEN NEW.analysis ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)'
         THEN '解析含第三方平台标识' END,
    CASE WHEN NEW.answer   ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)'
         THEN '答案含第三方平台标识' END
  );
  IF reason <> '' THEN
    INSERT INTO teacher_question_bank_invalid
      SELECT NEW.*, reason, NOW()
      ON CONFLICT (id) DO NOTHING;
    RETURN NULL; -- 跳过本次 INSERT / UPDATE，脏数据不进活跃表
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_dirty_question ON teacher_question_bank;
CREATE TRIGGER trg_guard_dirty_question
  BEFORE INSERT OR UPDATE ON teacher_question_bank
  FOR EACH ROW EXECUTE FUNCTION tg_guard_dirty_question();

COMMIT;

\echo '=== 清洗结果 ==='
SELECT
  (SELECT count(*) FROM teacher_question_bank)              AS active_questions,
  (SELECT count(*) FROM teacher_question_bank_invalid)      AS archived_invalid,
  (SELECT count(*) FROM teacher_question_bank WHERE is_invalid) AS still_marked_active;
