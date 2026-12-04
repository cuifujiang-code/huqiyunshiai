#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ir_reconcile_render.py v2 — W 重渲四件产物 ↔ IR 对账。

四件：original_answer / original_student / homework_answer / homework_student
检查：
  A) 双题号：任何段落不得出现「二次题号前缀」（如 "1． 1、．…"）
  B) 题号规则：原卷版（original_*）= 印刷号 {1..14,16,17,18}；作业版（homework_*）= 顺序号 1..17
  C) 图内嵌：word/media 中 sha256 命中 IR assets 的数量 ≥13；Q18 资产 sha 命中且 240×239 存在
  D) 答案表：*_student 必须是**单张** 2×(17+1)「题号/答案」表；拆表则 FAIL 并说明
用法：
  python _scripts/ir_reconcile_render.py --ir <ir.json> \
    --original-answer <docx> --original-student <docx> \
    --homework-answer <docx> --homework-student <docx>
"""
import argparse
import hashlib
import json
import os
import re
import zipfile
from io import BytesIO

from docx import Document
from PIL import Image

PRINTED = list(range(1, 15)) + [16, 17, 18]
SEQ = list(range(1, 18))
QNO_RE = re.compile(r'^\s*(\d{1,2})\s*[、．.]')
ANSWER_HEAD = re.compile(r'(题号|答案)')


def media_sha_set(docx_path):
    z = zipfile.ZipFile(docx_path)
    out, files = {}, []
    for n in z.namelist():
        if n.startswith('word/media/') and not n.endswith('/'):
            blob = z.read(n)
            out[hashlib.sha256(blob).hexdigest()] = n
            files.append((n, blob))
    return out, files, z


def ir_data(ir_path):
    irs = json.load(open(ir_path, encoding='utf-8'))
    nos = [q['no'] for q in irs]
    assets = []
    for q in irs:
        for a in q.get('assets') or []:
            if a.get('sha256'):
                assets.append((q['no'], a['sha256']))
    q18 = []
    for q in irs:
        if q['no'] == 18:
            for f in q.get('figures') or []:
                if f.get('width') == 240 and f.get('height') == 239:
                    for a in q.get('assets') or []:
                        if a.get('id', '').startswith(f['id']):
                            q18.append(a['sha256'])
    return irs, nos, assets, q18


def double_number_paragraphs(doc):
    """检测双题号（成品段落里不得出现二次题号前缀/残留印刷题号标点）。

    判定（命中任一即算双题号）：
      a) 「1. ．已知…」「1．．已知…」：渲染器加了题号，但题干残留印刷题号的「．/、」
      b) 「1． 1、．已知…」：同段出现两个题号前缀
      c) 段落只剩一个孤立题号（后续无题干文字，题干在下一段且也带号）
    """
    bad = []
    for p in doc.paragraphs:
        t = (p.text or '').strip()
        m1 = QNO_RE.match(t)
        if not m1:
            continue
        rest_raw = t[m1.end():]
        rest = rest_raw.lstrip()
        # a) 渲染器题号后紧跟残留标点（如 "1. ．" 或 "1．．"）
        if re.match(r'^[、．.。]', rest):
            bad.append(t[:70])
            continue
        # b) 剥掉第一层后仍以「数字+题号标点」开头
        if QNO_RE.match(rest):
            bad.append(t[:70])
            continue
        # c) 孤立题号段落（只有 "1."），若下一段也以题号开头 → 双号
        if not rest:
            bad.append(t[:70] + '（孤立题号段）')
    return bad


def number_stats(doc):
    seq = []
    for p in doc.paragraphs:
        m = QNO_RE.match((p.text or '').strip())
        if m:
            seq.append(int(m.group(1)))
    return seq, sorted(set(seq))


def answer_tables(doc, n_questions):
    hits = []
    for idx, t in enumerate(doc.tables):
        row0 = ' '.join(c.text.strip() for c in t.rows[0].cells) if len(t.rows) else ''
        if ANSWER_HEAD.search(row0):
            hits.append({'table_index': idx, 'rows': len(t.rows), 'cols': len(t.columns), 'header': row0[:60]})
    valid_single = len(hits) == 1 and hits[0]['rows'] == 2 and hits[0]['cols'] == n_questions + 1
    return hits, valid_single


def check_file(label, path, expect_set, assets, q18_sha, student=False, n_questions=17):
    res = {'edition': label, 'file': os.path.basename(path or ''), 'exists': bool(path) and os.path.isfile(path)}
    if not res['exists']:
        res['error'] = 'missing file'
        return res
    doc = Document(path)
    # A) 双题号
    dbl = double_number_paragraphs(doc)
    res['double_number_count'] = len(dbl)
    res['double_number_samples'] = dbl[:5]
    res['double_number_ok'] = len(dbl) == 0
    # B) 题号规则
    seq, uniq = number_stats(doc)
    res['numbers_raw'] = seq
    res['numbers_unique'] = uniq
    res['duplicates'] = len(seq) - len(uniq)
    res['numbers_expected'] = sorted(expect_set)
    res['numbers_ok'] = uniq == sorted(expect_set) and res['duplicates'] == 0
    # C) 图
    sha_map, files, z = media_sha_set(path)
    ir_sha = {s for _, s in assets}
    res['media_total'] = len(sha_map)
    res['figure_sha_hits'] = sum(1 for s in sha_map if s in ir_sha)
    res['figure_count_ok'] = res['figure_sha_hits'] >= len(assets)
    res['q18_sha_present'] = any(s in sha_map for s in q18_sha) if q18_sha else None
    dims = []
    for name, blob in files:
        try:
            w, h = Image.open(BytesIO(blob)).size
            if (w, h) == (240, 239):
                dims.append(name)
        except Exception:
            continue
    res['q18_240x239_media'] = dims
    res['q18_dim_ok'] = bool(dims)
    # D) 学生版答案表
    if student:
        tabs, ok = answer_tables(doc, n_questions)
        res['answer_tables'] = tabs
        res['answer_table_ok'] = ok
        res['answer_table_note'] = ('单张 2×%d 表 PASS' % (n_questions + 1)) if ok else (
            f'FAIL：找到 {len(tabs)} 张「题号/答案」表（要求单张 2×{n_questions + 1}）')
    res['pass'] = (res['double_number_ok'] and res['numbers_ok'] and res['figure_count_ok']
                   and res['q18_sha_present'] and res['q18_dim_ok']
                   and (res['answer_table_ok'] if student else True))
    res['issues'] = []
    if not res['double_number_ok']:
        res['issues'].append(f"双题号 {res['double_number_count']} 处")
    if not res['numbers_ok']:
        res['issues'].append(f"题号不符：实际 {uniq[:20]}（期望 {sorted(expect_set)}，重复 {res['duplicates']}）")
    if not res['figure_count_ok']:
        res['issues'].append(f"图内嵌不足：{res['figure_sha_hits']}/{len(assets)}")
    if not res['q18_sha_present']:
        res['issues'].append('Q18 图 sha 未命中')
    if not res['q18_dim_ok']:
        res['issues'].append('Q18 240×239 未找到')
    if student and not res['answer_table_ok']:
        res['issues'].append(res['answer_table_note'])
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ir', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\questions_ir_paper18.json')
    ap.add_argument('--original-answer', default=None)
    ap.add_argument('--original-student', default=None)
    ap.add_argument('--homework-answer', default=None)
    ap.add_argument('--homework-student', default=None)
    ap.add_argument('--yuan', default=None, help='兼容旧参数：原卷版（按 original_answer 处理）')
    ap.add_argument('--hw', default=None, help='兼容旧参数：作业版（按 homework_answer 处理）')
    ap.add_argument('--student', default=None, help='兼容旧参数：学生版（按 original_student 处理）')
    ap.add_argument('--appendix', default=None)
    ap.add_argument('--write-appendix', action='store_true')
    args = ap.parse_args()
    if args.yuan and not args.original_answer:
        args.original_answer = args.yuan
    if args.hw and not args.homework_answer:
        args.homework_answer = args.hw
    if args.student and not args.original_student:
        args.original_student = args.student
    irs, nos, assets, q18_sha = ir_data(args.ir)
    res = {'ir': os.path.basename(args.ir), 'ir_questions': len(irs), 'ir_numbers': nos,
           'ir_assets': len(assets), 'expected_printed': PRINTED, 'expected_seq': SEQ, 'checks': []}
    plan = [
        ('原卷版·解析/带答案', args.original_answer, PRINTED, False),
        ('原卷版·学生版', args.original_student, PRINTED, True),
        ('作业版·解析/带答案', args.homework_answer, SEQ, False),
        ('作业版·学生版', args.homework_student, SEQ, True),
    ]
    for label, path, expect, student in plan:
        if not path:
            continue
        res['checks'].append(check_file(label, path, expect, assets, q18_sha, student=student))
    res['pass'] = (len(irs) == 17 and nos == PRINTED and res['checks'] and all(c.get('pass') for c in res['checks']))
    print(json.dumps(res, ensure_ascii=False, indent=1))
    if args.write_appendix and args.appendix:
        lines = ['', '---', '', '## 附录：W 重渲对账（自动）', '',
                 f'- IR：`{res["ir"]}`；题数 {res["ir_questions"]}；资产 {res["ir_assets"]}',
                 f'- 期望：原卷版 {PRINTED}；作业版 1–17；图内嵌 ≥{res["ir_assets"]}；Q18=240×239；学生版答案表单张 2×18',
                 f'- **总判定：{"PASS" if res["pass"] else "FAIL"}**', '']
        for c in res['checks']:
            lines.append(f'### {c["edition"]}（{c.get("file")}）')
            lines.append(f'- 双题号：{c.get("double_number_count")} 处（OK={c.get("double_number_ok")}）{c.get("double_number_samples") or ""}')
            lines.append(f'- 题号：{c.get("numbers_unique")}（OK={c.get("numbers_ok")}，重复 {c.get("duplicates")}）')
            lines.append(f'- 图内嵌：{c.get("figure_sha_hits")}/{res["ir_assets"]}（media {c.get("media_total")}）')
            lines.append(f'- Q18：sha={c.get("q18_sha_present")} dim={c.get("q18_dim_ok")}')
            if 'answer_tables' in c:
                lines.append(f'- 答案表：{c.get("answer_tables")}；{c.get("answer_table_note")}')
            if c.get('issues'):
                lines.append(f'- 问题：{"；".join(c["issues"])}')
            lines.append('')
        with open(args.appendix, 'a', encoding='utf-8') as f:
            f.write('\n'.join(lines) + '\n')
        print('[appendix] appended →', args.appendix)
    if not res['pass']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
