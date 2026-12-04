-- 只读预览：三类脏数据的精确数量与口径
\echo '=== 1. 方括号图片占位符 [图片:N] ==='
SELECT count(*) AS bracket_img
FROM teacher_question_bank
WHERE content ~ '\[图片[:：]?[0-9]+\]';

\echo '=== 2. 完全无 $ 定界符但含裸 LaTeX 命令 ==='
SELECT count(*) AS bare_latex_no_dollar
FROM teacher_question_bank
WHERE content NOT LIKE '%$%'
  AND content ~ '\\[a-zA-Z]+';

\echo '=== 3. 含 $ 但仍有段外裸命令（用正则粗筛，需逐条确认） ==='
SELECT count(*) AS mixed_bare
FROM teacher_question_bank
WHERE content LIKE '%$%'
  AND (content ~ '[^$]\\[a-zA-Z]+' OR content ~ '^\\[a-zA-Z]+');

\echo '=== 4. Supabase 死链图片 ==='
SELECT count(*) AS supabase_img
FROM teacher_question_bank
WHERE content LIKE '%supabase.co/storage%' OR content LIKE '%supabase%';

\echo '=== 5. 当前总量与可见口径 ==='
SELECT count(*) AS total,
       count(*) FILTER (WHERE coalesce(is_dirty,false)=false AND coalesce(is_invalid,false)=false) AS active_clean,
       count(*) FILTER (WHERE visibility='public') AS public_cnt
FROM teacher_question_bank;

\echo '=== 6. 占位符题样本（前5条） ==='
SELECT id, coalesce(source_type,'NA') || '/' || coalesce(subject,'NA') AS src,
       left(regexp_replace(content,'[\n\r]',' ','g'),140) AS sample
FROM teacher_question_bank
WHERE content ~ '\[图片[:：]?[0-9]+\]'
ORDER BY created_at DESC LIMIT 5;

\echo '=== 7. 裸LaTeX题样本（前5条） ==='
SELECT id,
       left(regexp_replace(content,'[\n\r]',' ','g'),180) AS sample
FROM teacher_question_bank
WHERE content NOT LIKE '%$%' AND content ~ '\\[a-zA-Z]+'
ORDER BY created_at DESC LIMIT 5;
