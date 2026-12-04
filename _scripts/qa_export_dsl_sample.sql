SELECT json_agg(t) FROM (
  SELECT * FROM (
    (SELECT id, content, question_type FROM teacher_question_bank
     WHERE is_dirty=false AND is_invalid=false AND visibility='public' AND subject LIKE '%数学%'
       AND content LIKE '%四棱锥%' AND content !~* '<img' AND length(content) BETWEEN 40 AND 400
     ORDER BY md5(id::text) LIMIT 3)
    UNION ALL
    (SELECT id, content, question_type FROM teacher_question_bank
     WHERE is_dirty=false AND is_invalid=false AND visibility='public' AND subject LIKE '%数学%'
       AND content LIKE '%三棱锥%' AND content !~* '<img' AND length(content) BETWEEN 40 AND 400
     ORDER BY md5(id::text) LIMIT 3)
    UNION ALL
    (SELECT id, content, question_type FROM teacher_question_bank
     WHERE is_dirty=false AND is_invalid=false AND visibility='public' AND subject LIKE '%数学%'
       AND content LIKE '%正方体%' AND content !~* '<img' AND length(content) BETWEEN 40 AND 400
     ORDER BY md5(id::text) LIMIT 3)
    UNION ALL
    (SELECT id, content, question_type FROM teacher_question_bank
     WHERE is_dirty=false AND is_invalid=false AND visibility='public' AND subject LIKE '%数学%'
       AND content LIKE '%棱柱%' AND content !~* '<img' AND length(content) BETWEEN 40 AND 400
     ORDER BY md5(id::text) LIMIT 3)
  ) u
) t;
