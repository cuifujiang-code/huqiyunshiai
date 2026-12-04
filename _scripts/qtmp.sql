SELECT id,
 (length(content)-length(replace(content,'$','')))%2 AS dollar_odd,
 ((length(content)-length(replace(content,'$$','')))/2)%2 AS ddollar_odd,
 (content ~ '\\begin') AS has_begin,
 (content !~ '\$') AS no_dollar,
 left(content,70)
FROM teacher_question_bank WHERE id IN ('1ac274d7-2b40-4f5a-9c23-405f32a2f558','2dcfe192-86a0-473b-a343-1a6724587750','6cd954cd-3183-42f9-a674-e8eb3d7b02cd','c8575948-e688-47e6-bf44-ad48ed5928f4','935526d5-3d26-43dc-8aed-f48e9dd1604a');