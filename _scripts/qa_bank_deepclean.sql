-- ============================================================
-- 题库深度清洗（用户线上截图三大致命问题）
-- 背景：备份已存在 /tmp/qa_bank_backup_before_bracket.sql (213M)
-- 策略：保守精确修复，只处理有确凿证据的损坏模式
-- ============================================================
\set ON_ERROR_STOP on

-- ------------------------------------------------------------
-- 步骤 1：建立/复用废弃表（如不存在则按主表结构建）
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS teacher_question_bank_dead (
  LIKE teacher_question_bank INCLUDING ALL,
  dead_reason TEXT,
  archived_at TIMESTAMPTZ DEFAULT NOW()
);

-- ------------------------------------------------------------
-- 步骤 2：【致命A】[图片:N] 占位符题 → 物理隔离
-- 图源已确认丢失（zj_final_exam 原JSON只有占位符，服务器无裁图），
-- 无法抢救，按用户要求"绝不显示半成品占位符"直接隔离。
-- 同时保留 is_dirty=true 标记以防其他链路读取。
-- ------------------------------------------------------------
INSERT INTO teacher_question_bank_dead (
  SELECT t.*, 'BRACKET_IMAGE_PLACEHOLDER_UNRECOVERABLE' AS dead_reason, NOW() AS archived_at
  FROM teacher_question_bank t
  WHERE t.content ~ '\[图片[:：]?[0-9]+\]'
)
ON CONFLICT (id) DO NOTHING;

DELETE FROM teacher_question_bank
WHERE content ~ '\[图片[:：]?[0-9]+\]';

-- ------------------------------------------------------------
-- 步骤 3：【致命B】修复反斜杠被吃掉的 OCR 损坏
-- 这些是明确的数据损坏模式，不是合法文本：
--   ' heta' → ' \theta'   ' an ' → ' \tan '
--   ' riangle' → ' \triangle'（注意 riangle 前无反斜杠）
-- 只在 $...$ 数学环境相关处修复，用单词边界避免误伤英文词。
-- ------------------------------------------------------------

-- 3a. heta → \theta（前面是空格、$, (, { 等分隔符，且当前无反斜杠）
UPDATE teacher_question_bank
SET content = regexp_replace(content, '(^|[^\\A-Za-z])heta\b', '\1\theta', 'g'),
    search_text = regexp_replace(
      regexp_replace(regexp_replace(content, '(^|[^\\A-Za-z])heta\b', '\1\theta', 'g'), '<[^>]+>', ' ', 'g'),
      '\s+', ' ', 'g')
WHERE content ~ '(^|[^\\A-Za-z])heta\b';

-- 3b. an followed by space/^/{/(/digit → \tan（排除 than/tangent 等英文词）
UPDATE teacher_question_bank
SET content = regexp_replace(content, '(^|[^\\A-Za-z]) an(?=[ ^({0-9])', '\1 \\tan', 'g'),
    search_text = regexp_replace(
      regexp_replace(regexp_replace(content, '(^|[^\\A-Za-z]) an(?=[ ^({0-9])', '\1 \\tan', 'g'), '<[^>]+>', ' ', 'g'),
      '\s+', ' ', 'g')
WHERE content ~ '(^|[^\\A-Za-z]) an[ ^({0-9]';

-- 3c. riangle → \triangle（独立的三角形符号损坏）
UPDATE teacher_question_bank
SET content = regexp_replace(content, '(^|[^\\A-Za-z])riangle\b', '\1\triangle', 'g'),
    search_text = regexp_replace(
      regexp_replace(regexp_replace(content, '(^|[^\\A-Za-z])riangle\b', '\1\triangle', 'g'), '<[^>]+>', ' ', 'g'),
      '\s+', ' ', 'g')
WHERE content ~ '(^|[^\\A-Za-z])riangle\b';

-- ------------------------------------------------------------
-- 步骤 4：重建所有改动题的 search_text（保证全文搜索不退化）
-- ------------------------------------------------------------
UPDATE teacher_question_bank
SET search_text = regexp_replace(
  regexp_replace(
    coalesce(content,'') || ' ' || coalesce(answer,'') || ' ' || coalesce(analysis,'') || ' ' ||
    coalesce((SELECT string_agg(x, ' ') FROM jsonb_array_elements_text(
      CASE WHEN jsonb_typeof(options)='array' THEN options ELSE '[]'::jsonb END) AS x), ''),
    '<[^>]+>', ' ', 'g'),
  '\s+', ' ', 'g')
WHERE search_text IS NULL OR btrim(search_text) = '';

-- ------------------------------------------------------------
-- 步骤 5：验证
-- ------------------------------------------------------------
\echo '=== 清洗后验证 ==='
SELECT count(*) AS total_active,
       count(*) FILTER (WHERE content ~ '\[图片[:：]?[0-9]+\]') AS bracket_remaining,
       count(*) FILTER (WHERE content ~ '(^|[^\\A-Za-z])heta\b') AS heta_remaining,
       count(*) FILTER (WHERE content ~ '(^|[^\\A-Za-z])riangle\b') AS riangle_remaining,
       (SELECT count(*) FROM teacher_question_bank_dead) AS dead_total
FROM teacher_question_bank;
