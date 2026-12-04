-- 题库 search_text 回填（幂等，可重复执行）
-- 口径对齐 teacher-api/server/teacher/questionSearch.js::buildQuestionSearchText
--   content + options + analysis + answer，剥离 HTML 标签并压缩空白
-- 只更新活跃干净题；废弃表与 dirty 隐藏题不动。

WITH opts AS (
  SELECT
    id,
    CASE
      WHEN jsonb_typeof(options) = 'array' THEN (
        SELECT string_agg(x.v, E'\n') FROM jsonb_array_elements_text(options) AS x(v)
      )
      WHEN jsonb_typeof(options) = 'object' THEN (
        SELECT string_agg(x.v, E'\n') FROM jsonb_each_text(options) AS x(v)
      )
      ELSE COALESCE(options #>> '{}', '')
    END AS options_text
  FROM teacher_question_bank
),
built AS (
  SELECT
    b.id,
    btrim(
      regexp_replace(
        concat_ws(
          E'\n',
          regexp_replace(COALESCE(b.content, ''), '<[^>]*>', ' ', 'g'),
          regexp_replace(o.options_text, '<[^>]*>', ' ', 'g'),
          regexp_replace(COALESCE(b.analysis, ''), '<[^>]*>', ' ', 'g'),
          COALESCE(b.answer, '')
        ),
        '\s+', ' ', 'g'
      )
    ) AS search_text
  FROM teacher_question_bank b
  JOIN opts o ON o.id = b.id
  WHERE COALESCE(b.is_dirty, false) = false
    AND COALESCE(b.is_invalid, false) = false
)
UPDATE teacher_question_bank t
SET search_text = b.search_text
FROM built b
WHERE t.id = b.id
  AND t.search_text IS DISTINCT FROM b.search_text;

-- 验收
SELECT 'empty_after' AS label, count(*)::text AS value
FROM teacher_question_bank
WHERE COALESCE(is_dirty, false) = false
  AND COALESCE(is_invalid, false) = false
  AND COALESCE(search_text, '') = '';

SELECT 'active_total' AS label, count(*)::text AS value
FROM teacher_question_bank
WHERE COALESCE(is_dirty, false) = false
  AND COALESCE(is_invalid, false) = false;

-- 数据库级兜底：任何后续 INSERT / UPDATE 若 search_text 为空，自动按同一口径生成
CREATE OR REPLACE FUNCTION teacher_question_bank_ensure_search_text()
RETURNS trigger AS $$
DECLARE
  v_options_text text;
BEGIN
  IF NEW.search_text IS NOT NULL AND btrim(NEW.search_text) <> '' THEN
    RETURN NEW;
  END IF;

  CASE jsonb_typeof(NEW.options)
    WHEN 'array' THEN
      SELECT string_agg(x.v, E'\n') INTO v_options_text
      FROM jsonb_array_elements_text(NEW.options) AS x(v);
    WHEN 'object' THEN
      SELECT string_agg(x.v, E'\n') INTO v_options_text
      FROM jsonb_each_text(NEW.options) AS x(v);
    ELSE
      v_options_text := COALESCE(NEW.options #>> '{}', '');
  END CASE;

  NEW.search_text := btrim(regexp_replace(
    concat_ws(
      E'\n',
      regexp_replace(COALESCE(NEW.content, ''), '<[^>]*>', ' ', 'g'),
      regexp_replace(COALESCE(v_options_text, ''), '<[^>]*>', ' ', 'g'),
      regexp_replace(COALESCE(NEW.analysis, ''), '<[^>]*>', ' ', 'g'),
      COALESCE(NEW.answer, '')
    ),
    '\s+', ' ', 'g'
  ));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_ensure_search_text ON teacher_question_bank;
CREATE TRIGGER trg_ensure_search_text
BEFORE INSERT OR UPDATE OF content, options, analysis, answer, search_text
ON teacher_question_bank
FOR EACH ROW EXECUTE FUNCTION teacher_question_bank_ensure_search_text();
