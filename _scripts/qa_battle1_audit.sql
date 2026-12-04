-- 战役一：废题特征盘点（只读）
SELECT 'active' AS tbl,
  count(*) AS total,
  count(*) FILTER (WHERE content LIKE '%【公式】%' OR options::text LIKE '%【公式】%' OR analysis LIKE '%【公式】%') AS f_formula,
  count(*) FILTER (WHERE content LIKE '%【公式待补】%') AS f_daibu,
  count(*) FILTER (WHERE content ~* '\[图片[：:]?[0-9]+\]') AS f_bracket,
  count(*) FILTER (WHERE content LIKE '%[图片占位符]%') AS f_placeholder,
  count(*) FILTER (WHERE content ILIKE '%supabase%' OR options::text ILIKE '%supabase%' OR analysis ILIKE '%supabase%') AS f_supabase,
  count(*) FILTER (WHERE content ~* '<img') AS with_img
FROM teacher_question_bank
UNION ALL
SELECT 'dead',
  count(*),
  count(*) FILTER (WHERE content LIKE '%【公式】%' OR options::text LIKE '%【公式】%' OR analysis LIKE '%【公式】%'),
  count(*) FILTER (WHERE content LIKE '%【公式待补】%'),
  count(*) FILTER (WHERE content ~* '\[图片[：:]?[0-9]+\]'),
  count(*) FILTER (WHERE content LIKE '%[图片占位符]%'),
  count(*) FILTER (WHERE content ILIKE '%supabase%' OR options::text ILIKE '%supabase%' OR analysis ILIKE '%supabase%'),
  count(*) FILTER (WHERE content ~* '<img')
FROM teacher_question_bank_dead;
