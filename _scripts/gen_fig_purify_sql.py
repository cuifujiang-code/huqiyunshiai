#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成坏图清洗 SQL：批量更新 content + 隔离纯图题"""
import json

ids = json.load(open('/home/ubuntu/fig_pure_ids.json', encoding='utf-8'))
inlist = ', '.join("'%s'" % i for i in ids) if ids else "''"

sql = f"""\\set ON_ERROR_STOP on
BEGIN;

CREATE TEMP TABLE fig_fix (id uuid, content text);
COPY fig_fix FROM '/tmp/fig_purified.csv' WITH (FORMAT csv);

UPDATE teacher_question_bank t
SET content = f.content,
    updated_at = NOW()
FROM fig_fix f
WHERE t.id = f.id;

-- 仅隔离「移除坏图后已无实质内容」的纯图题
INSERT INTO teacher_question_bank_dead
SELECT t.*, 'PURE_IMAGE_ONLY', NOW()
FROM teacher_question_bank t
WHERE t.id IN ({inlist})
ON CONFLICT (id) DO NOTHING;

DELETE FROM teacher_question_bank WHERE id IN ({inlist});

COMMIT;

SELECT 'updated' AS k, count(*)::text AS v FROM fig_fix
UNION ALL SELECT 'db_with_img', count(*)::text FROM teacher_question_bank WHERE content ~* '<img'
UNION ALL SELECT 'db_total', count(*)::text FROM teacher_question_bank
UNION ALL SELECT 'dead_total', count(*)::text FROM teacher_question_bank_dead;
"""

open('/tmp/fig_purify.sql', 'w', encoding='utf-8').write(sql)
print('SQL_WRITTEN', len(sql), 'PURE', len(ids))
