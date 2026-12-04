SELECT json_agg(t) FROM (
  SELECT * FROM (
    -- 立体几何：优先带二面角/棱锥/正方体的复杂题
    (SELECT id, content, '3d'::text AS kind FROM teacher_question_bank
     WHERE is_dirty=false AND is_invalid=false AND visibility='public' AND subject LIKE '%数学%'
       AND content !~* '<img'
       AND (content LIKE '%二面角%' OR content LIKE '%四棱锥%' OR content LIKE '%三棱锥%'
            OR content LIKE '%正方体%' OR content LIKE '%棱柱%' OR content LIKE '%棱台%')
       AND content LIKE '%如图%'
       AND length(content) BETWEEN 60 AND 500
     ORDER BY (CASE WHEN content LIKE '%二面角%' THEN 0 ELSE 1 END), md5(id::text)
     LIMIT 15)
    UNION ALL
    -- 函数图象
    (SELECT id, content, 'func'::text AS kind FROM teacher_question_bank
     WHERE is_dirty=false AND is_invalid=false AND visibility='public' AND subject LIKE '%数学%'
       AND content !~* '<img'
       AND (content LIKE '%图象%' OR content LIKE '%图像%')
       AND content LIKE '%函数%'
       AND content LIKE '%如图%'
       AND length(content) BETWEEN 40 AND 400
     ORDER BY md5(id::text)
     LIMIT 15)
  ) u
) t;
