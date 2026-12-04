SELECT
  count(*) AS total_geo_text,
  count(*) FILTER (WHERE question_type LIKE '%解答%') AS jieda,
  count(*) FILTER (WHERE question_type LIKE '%选择%') AS xuanze,
  count(*) FILTER (WHERE question_type LIKE '%填空%') AS tiankong,
  count(*) FILTER (WHERE content LIKE '%如图%') AS ru_tu,
  count(*) FILTER (WHERE content LIKE '%正方体%') AS zhengfangti,
  count(*) FILTER (WHERE content LIKE '%四棱锥%') AS silengzhui,
  count(*) FILTER (WHERE content LIKE '%三棱锥%') AS sanlengzhui,
  count(*) FILTER (WHERE content LIKE '%棱柱%') AS lengzhu
FROM teacher_question_bank
WHERE is_dirty = false AND is_invalid = false AND visibility = 'public'
  AND subject LIKE '%数学%'
  AND (content LIKE '%如图%' OR content LIKE '%下图%' OR content LIKE '%正方体%'
       OR content LIKE '%四棱锥%' OR content LIKE '%三棱锥%' OR content LIKE '%棱柱%')
  AND content !~* '<img';
