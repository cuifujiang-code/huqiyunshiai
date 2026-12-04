SELECT json_agg(json_build_object('id', id, 'content', content))
FROM teacher_question_bank
WHERE is_dirty = false AND is_invalid = false AND visibility = 'public'
  AND subject LIKE '%数学%'
  AND (content LIKE '%如图%' OR content LIKE '%下图%' OR content LIKE '%正方体%'
       OR content LIKE '%四棱锥%' OR content LIKE '%三棱锥%' OR content LIKE '%棱柱%'
       OR content LIKE '%棱台%' OR content LIKE '%长方体%')
  AND content !~* '<img';
