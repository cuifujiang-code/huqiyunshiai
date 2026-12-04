\pset pager off
-- 1. 带图题总数
SELECT count(*) AS with_img_total FROM teacher_question_bank WHERE content ~* '<img[^>]+src=';

-- 2. 按 URL 类型分组（data:image 内联 vs http(s) 外链 vs 其他）
SELECT
  CASE
    WHEN content ~* '<img[^>]+src=["'']data:image' THEN 'data:image_inline'
    WHEN content ~* '<img[^>]+src=["'']https?://' THEN 'http_external'
    ELSE 'other'
  END AS url_kind,
  count(*) AS cnt
FROM teacher_question_bank
WHERE content ~* '<img[^>]+src='
GROUP BY 1 ORDER BY 2 DESC;

-- 3. http(s) 外链按域名分组
SELECT
  regexp_replace(substring(content from '<img[^>]+src=["''](https?://[^"'']+)'), '^https?://([^/]+).*$', '\1') AS host,
  count(*) AS cnt
FROM teacher_question_bank
WHERE content ~* '<img[^>]+src=["'']https?://'
GROUP BY 1 ORDER BY 2 DESC;

-- 4. supabase 死链域名的题里，是否还有别名域名
SELECT count(*) AS supabase_host FROM teacher_question_bank
WHERE content LIKE '%mvcdpeddwugpenvsegim.supabase.co%';
