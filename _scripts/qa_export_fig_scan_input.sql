SELECT json_agg(json_build_object('id', id, 'content', content))
FROM teacher_question_bank
WHERE content ~* '<img[^>]+src=';
