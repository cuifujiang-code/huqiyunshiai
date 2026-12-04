\pset format unaligned
\pset tuples_only on
-- 真正"如图/下图所示/图中所示/如图所示"但完全无图片标记的题（剔除函数图象纯文字）
SELECT count(*) FROM teacher_question_bank
WHERE (content ~ '如图' OR content ~ '下图所示' OR content ~ '图中所示' OR content ~ '如图所示')
  AND content !~* '<img|data:image|\[图片|【图片|\[附图|FIGURE'
  AND content !~ '函数图象|图象关于|的图象|图象是|图像关于|的图像|函数图像|图像是';
-- 这批题的来源分布
SELECT source_type, count(*) FROM teacher_question_bank
WHERE (content ~ '如图' OR content ~ '下图所示' OR content ~ '图中所示' OR content ~ '如图所示')
  AND content !~* '<img|data:image|\[图片|【图片|\[附图|FIGURE'
  AND content !~ '函数图象|图象关于|的图象|图象是|图像关于|的图像|函数图像|图像是'
GROUP BY source_type ORDER BY count(*) DESC;
