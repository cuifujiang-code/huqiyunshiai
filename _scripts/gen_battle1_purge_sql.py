#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""战役一：生成废题物理删除 SQL"""
import json
import os

SCAN = '/home/ubuntu/active_bad_verified.json'
OUT = '/tmp/battle1_purge.sql'

# 文本类废题特征（活跃库 & 废弃表共用）
TEXT_COND = """(
    content LIKE '%【公式】%' OR options::text LIKE '%【公式】%' OR analysis LIKE '%【公式】%'
 OR content LIKE '%【公式待补】%'
 OR content LIKE '%[图片占位符]%'
 OR content ~* '\\[图片[：:]?[0-9]+\\]'
 OR content ILIKE '%supabase%' OR options::text ILIKE '%supabase%' OR analysis ILIKE '%supabase%'
)"""

bad_img_ids = []
if os.path.exists(SCAN):
    try:
        data = json.load(open(SCAN, encoding='utf-8'))
        bad_img_ids = data.get('badQids') or []
    except Exception as e:
        print('SCAN_READ_FAIL', e)

img_cond = ""
if bad_img_ids:
    inlist = ', '.join("'%s'" % i for i in bad_img_ids)
    img_cond = f"\n OR id IN ({inlist})"

active_cond = TEXT_COND[:-1] + img_cond + ')'
dead_cond = TEXT_COND

sql = f"""\\set ON_ERROR_STOP on
BEGIN;

\\echo '=== BEFORE ==='
SELECT 'active_total' AS k, count(*)::text AS v FROM teacher_question_bank
UNION ALL SELECT 'active_formula', count(*)::text FROM teacher_question_bank
  WHERE content LIKE '%【公式】%' OR options::text LIKE '%【公式】%' OR analysis LIKE '%【公式】%'
UNION ALL SELECT 'active_placeholder', count(*)::text FROM teacher_question_bank
  WHERE content LIKE '%[图片占位符]%'
UNION ALL SELECT 'active_badimg', {len(bad_img_ids)}::text
UNION ALL SELECT 'dead_total', count(*)::text FROM teacher_question_bank_dead;

\\echo '=== DELETE ==='
DELETE FROM teacher_question_bank WHERE {active_cond};
DELETE FROM teacher_question_bank_dead WHERE {dead_cond};

\\echo '=== AFTER ==='
SELECT 'active_total' AS k, count(*)::text AS v FROM teacher_question_bank
UNION ALL SELECT 'active_formula', count(*)::text FROM teacher_question_bank
  WHERE content LIKE '%【公式】%' OR options::text LIKE '%【公式】%' OR analysis LIKE '%【公式】%'
UNION ALL SELECT 'active_daibu', count(*)::text FROM teacher_question_bank
  WHERE content LIKE '%【公式待补】%'
UNION ALL SELECT 'active_placeholder', count(*)::text FROM teacher_question_bank
  WHERE content LIKE '%[图片占位符]%'
UNION ALL SELECT 'active_bracket', count(*)::text FROM teacher_question_bank
  WHERE content ~* '\\[图片[：:]?[0-9]+\\]'
UNION ALL SELECT 'active_supabase', count(*)::text FROM teacher_question_bank
  WHERE content ILIKE '%supabase%' OR options::text ILIKE '%supabase%' OR analysis ILIKE '%supabase%'
UNION ALL SELECT 'dead_total', count(*)::text FROM teacher_question_bank_dead;

COMMIT;
"""

open(OUT, 'w', encoding='utf-8').write(sql)
print('SQL_WRITTEN', OUT)
print('BAD_IMG_IDS', len(bad_img_ids))
