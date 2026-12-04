#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ir_reconcile_render.py — W 重渲产物 ↔ IR 对账（17 题版）。

检查：
  1) 17 题；题号集合按版本校验：原卷版=印刷号 {1..14,16,17,18}；作业版=顺序号 {1..17}
  2) 图内嵌总数：docx word/media 中 sha256 命中 IR assets 的数量 = 13（IR 真实资产数）
  3) Q18 图：IR 中 240×239 资产 sha256 必须出现在 docx media 中
  4) 学生版答案表：存在 2 行、列数 = 17+1 的表格（题号/答案）
输出：JSON 结果 + 追加到 IR_FIGURE_ASSETS_18Q.md 的附录（--appendix）
用法：
  python _scripts/ir_reconcile_render.py --ir <ir.json> --yuan <原卷版.docx> --student <学生版.docx> [--hw <作业版.docx>]
"""
import argparse
import hashlib
import json
import os
import re
import zipfile

from docx import Document
from PIL import Image
from io import BytesIO

PRINTED = list(range(1, 15)) + [16, 17, 18]
SEQ = list(range(1, 18))
QNO_RE = re.compile(r'^\s*(\d{1,2})\s*[、．.]')


def media_sha_set(docx_path):
    z = zipfile.ZipFile(docx_path)
    out = {}
    for n in z.namelist():
        if n.startswith('word/media/') and not n.endswith('/'):
            blob = z.read(n)
            out[hashlib.sha256(blob).hexdigest()] = n
    return out, z


def ir_assets(ir_path):
    irs = json.load(open(ir_path, encoding='utf-8'))
    nos = [q['no'] for q in irs]
    assets = []
    for q in irs:
        for a in q.get('assets') or []:
            if a.get('sha256'):
                assets.append((q['no'], a['sha256'], a['id'], a['path']))
    q18 = []
    for q in irs:
        if q['no'] == 18:
            for f in q.get('figures') or []:
                if f.get('width') == 240 and f.get('height') == 239:
                    for a in q.get('assets') or []:
                        if a.get('id', '').startswith(f['id']):
                            q18.append(a['sha256'])
    return irs, nos, assets, q18


def docx_numbers(docx_path, expect_set):
    d = Document(docx_path)
    nums = []
    for p in d.paragraphs:
        m = QNO_RE.match((p.text or '').strip())
        if m:
            nums.append(int(m.group(1)))
    uniq = []
    for n in nums:
        if n not in uniq:
            uniq.append(n)
    return uniq, set(expect_set) == set(uniq)


def student_answer_table(docx_path, n_questions):
    d = Document(docx_path)
    tables = []
    for t in d.tables:
        rows, cols = len(t.rows), len(t.columns)
        header = ' '.join(c.text.strip() for c in t.rows[0].cells) if rows else ''
        if rows == 2 and cols == n_questions + 1:
            tables.append((rows, cols, header[:60]))
    return tables


def check_docx(docx_path, expect_set, ir_sha_set, ir_assets_list, q18_sha, is_student=False):
    res = {'file': os.path.basename(docx_path), 'exists': os.path.isfile(docx_path)}
    if not res['exists']:
        return res
    sha_map, z = media_sha_set(docx_path)
    embedded = [s for s in sha_map if s in ir_sha_set]
    res['media_total'] = len(sha_map)
    res['figure_sha_hits'] = len(embedded)
    res['figure_count_ok'] = len(embedded) >= len(ir_assets_list)
    res['q18_sha_present'] = any(s in sha_map for s in q18_sha) if q18_sha else None
    nums, ok = docx_numbers(docx_path, expect_set)
    res['question_numbers'] = nums
    res['question_numbers_ok'] = ok
    res['expected_numbers'] = sorted(expect_set)
    if is_student:
        tabs = student_answer_table(docx_path, len(expect_set))
        res['answer_tables'] = tabs
        res['answer_table_ok'] = bool(tabs)
        res['answer_table_rows'] = tabs[0][0] if tabs else 0
        res['answer_table_cols'] = tabs[0][1] if tabs else 0
    # Q18 尺寸校验：逐个 media 文件尺寸匹配 240x239
    q18_dims = []
    for name in sha_map.values():
        try:
            blob = z.read(name)
            w, h = Image.open(BytesIO(blob)).size
            if (w, h) == (240, 239):
                q18_dims.append(name)
        except Exception:
            continue
    res['q18_240x239_media'] = q18_dims
    res['q18_dim_ok'] = bool(q18_dims)
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ir', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\questions_ir_paper18.json')
    ap.add_argument('--yuan', default=None, help='原卷版 docx（印刷号 1-14,16-18）')
    ap.add_argument('--hw', default=None, help='作业版 docx（顺序号 1-17）')
    ap.add_argument('--student', default=None, help='学生版 docx（答案表 17 行题号）')
    ap.add_argument('--appendix', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\IR_FIGURE_ASSETS_18Q.md')
    args = ap.parse_args()
    irs, nos, assets, q18_sha = ir_assets(args.ir)
    ir_sha_set = {s for _, s, _, _ in assets}
    res = {'ir': os.path.basename(args.ir), 'ir_questions': len(irs), 'ir_numbers': nos,
           'ir_assets': len(assets), 'expected_printed': PRINTED, 'expected_seq': SEQ}
    checks = []
    for label, path, expect, student in (('原卷版', args.yuan, PRINTED, False),
                                         ('作业版', args.hw, SEQ, False),
                                         ('学生版', args.student, PRINTED, True)):
        if not path:
            continue
        c = check_docx(path, expect, ir_sha_set, assets, q18_sha, is_student=student)
        c['edition'] = label
        checks.append(c)
    res['checks'] = checks
    # 汇总
    all_ok = len(irs) == 17 and nos == PRINTED
    for c in checks:
        all_ok = all_ok and c.get('exists') and c.get('question_numbers_ok') and c.get('figure_count_ok') and c.get('q18_sha_present')
        if c.get('edition') == '学生版':
            all_ok = all_ok and c.get('answer_table_ok')
    res['pass'] = all_ok
    print(json.dumps(res, ensure_ascii=False, indent=1))
    # 写附录
    if args.appendix:
        lines = ['', '---', '', '## 附录：W 重渲对账（自动）', '',
                 f'- IR：`{res["ir"]}`；题数 {res["ir_questions"]}；题号 {res["ir_numbers"]}；资产 {res["ir_assets"]}',
                 f'- 期望：原卷版印刷号 {PRINTED}；作业版顺序号 1–17；图内嵌 ≥{res["ir_assets"]}；Q18=240×239；学生版答案表 2 行×(17+1) 列',
                 f'- **总判定：{"PASS" if res["pass"] else "FAIL / 待补"}**', '']
        for c in checks:
            lines.append(f'### {c["edition"]}（{c["file"]}）')
            lines.append(f'- 文件存在：{c["exists"]}；题号：{c.get("question_numbers")}（规则 OK={c.get("question_numbers_ok")}）')
            lines.append(f'- 图内嵌：media 总数 {c.get("media_total")}，命中 IR sha256 {c.get("figure_sha_hits")}（≥{res["ir_assets"]}：{c.get("figure_count_ok")}）')
            lines.append(f'- Q18：sha 命中={c.get("q18_sha_present")}；media 中 240×239={c.get("q18_dim_ok")}')
            if c.get('edition') == '学生版':
                lines.append(f'- 答案表：{c.get("answer_tables")}（2 行×17+1 列 OK={c.get("answer_table_ok")}）')
            lines.append('')
        with open(args.appendix, 'a', encoding='utf-8') as f:
            f.write('\n'.join(lines) + '\n')
        print('[appendix] appended →', args.appendix)
    if not all_ok:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
