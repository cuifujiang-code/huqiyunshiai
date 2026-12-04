#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 DSL 补图结果回填进题目 content（图插在题干后）"""
import csv
import json

SRC = '/tmp/dsl_all.json'
RES = '/tmp/dsl_all_out.json'
OUT_CSV = '/tmp/dsl_backfill.csv'
OUT_SQL = '/tmp/dsl_backfill.sql'

questions = {q['id']: q.get('content') or '' for q in json.load(open(SRC, encoding='utf-8'))}
results = json.load(open(RES, encoding='utf-8'))

ok = [r for r in results if r.get('ok') and r.get('url')]
print('OK_COUNT', len(ok))

IMG_TPL = ('<p><img src="{url}" alt="几何图形" '
           'style="display:block;max-width:80%;max-height:200px;object-fit:contain;margin:8px auto;" /></p>')

with open(OUT_CSV, 'w', encoding='utf-8', newline='') as f:
    w = csv.writer(f)
    for r in ok:
        qid = r['id']
        base = questions.get(qid)
        if not base:
            continue
        if '<img' in base:
            continue
        new_content = base.rstrip() + '\n' + IMG_TPL.format(url=r['url'])
        w.writerow([qid, new_content])

sql = """\\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE dsl_fix (id uuid, content text);
COPY dsl_fix FROM '/tmp/dsl_backfill.csv' WITH (FORMAT csv);
UPDATE teacher_question_bank t
SET content = f.content, updated_at = NOW()
FROM dsl_fix f WHERE t.id = f.id;
COMMIT;
SELECT 'backfilled' AS k, count(*)::text AS v FROM dsl_fix;
"""
open(OUT_SQL, 'w', encoding='utf-8').write(sql)
print('SQL_WRITTEN', OUT_SQL)
