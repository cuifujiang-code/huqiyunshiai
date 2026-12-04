#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""GGB 补图回填：把 ggb_*.png 插入题干后；失败题打 [⚠️图形待补]"""
import csv
import json

SRC = '/tmp/ggb_all.json'
RES = '/tmp/ggb_all_out.json'
OUT_CSV = '/tmp/ggb_backfill.csv'
OUT_SQL = '/tmp/ggb_backfill.sql'

questions = {q['id']: (q.get('content') or '') for q in json.load(open(SRC, encoding='utf-8'))}
results = json.load(open(RES, encoding='utf-8'))

IMG_TPL = ('<p><img src="{url}" alt="几何图形" '
           'style="display:block;max-width:80%;max-height:260px;object-fit:contain;margin:8px auto;" /></p>')
TODO_TAG = '<p><span style="color:#c00;">[⚠️图形待补]</span></p>'

ok_n, todo_n = 0, 0
with open(OUT_CSV, 'w', encoding='utf-8', newline='') as f:
    w = csv.writer(f)
    for r in results:
        qid = r['id']
        base = questions.get(qid)
        if not base or '<img' in base:
            continue
        if r.get('ok') and r.get('url'):
            new_content = base.rstrip() + '\n' + IMG_TPL.format(url=r['url'])
            ok_n += 1
        else:
            new_content = base.rstrip() + '\n' + TODO_TAG
            todo_n += 1
        w.writerow([qid, new_content])

sql = """\\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE ggb_fix (id uuid, content text);
COPY ggb_fix FROM '/tmp/ggb_backfill.csv' WITH (FORMAT csv);
UPDATE teacher_question_bank t
SET content = f.content, updated_at = NOW()
FROM ggb_fix f WHERE t.id = f.id;
COMMIT;
SELECT 'updated' AS k, count(*)::text AS v FROM ggb_fix;
"""
open(OUT_SQL, 'w', encoding='utf-8').write(sql)
print('OK_IMAGES', ok_n, 'TODO_TAG', todo_n)
