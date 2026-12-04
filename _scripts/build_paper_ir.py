#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""build_paper_ir.py — 读组卷 IR → 生成 解析版/学生版 docx（A 侧组卷流程）。

标准（与 W 对齐；W 负责最终渲染器，本脚本先出可对照原型）：
  A4；页边距 上下 20mm / 左右 17mm；标题 15pt 居中；信息栏 10.5pt；
  题号「n．」全角；选项短(≤10字) 4 列 / 长 2×2；图内嵌居中；缺图显示占位；
  页脚「试卷第X页（共N页）」；解析版每题【答案】【分析】【详解】；
  学生版无答案/解析，卷末「题号 / 答案」两行表。
说明：公式暂以文本保留（OMML 由 W 渲染器负责），图若为远程 URL 且本地无文件则显示占位。
"""
import argparse
import json
import os
import re

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor


def _field(paragraph, instr):
    r = paragraph.add_run()
    fld = OxmlElement('w:fldSimple')
    fld.set(qn('w:instr'), instr)
    t = OxmlElement('w:t')
    fld.append(t)
    r._r.append(fld)


def _footer(doc):
    sec = doc.sections[0]
    p = sec.footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run('试卷第 ')
    _field(p, ' PAGE ')
    p.add_run(' 页（共 ')
    _field(p, ' NUMPAGES ')
    p.add_run(' 页）')
    r.font.size = Pt(9)


def _setup(doc):
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Mm(210), Mm(297)
    sec.top_margin, sec.bottom_margin = Mm(20), Mm(20)
    sec.left_margin, sec.right_margin = Mm(17), Mm(17)
    _footer(doc)


def _title(doc, text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(text)
    r.font.size = Pt(15)
    r.font.bold = True


def _info_bar(doc):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run('姓名：____________　班级：____________　考号：____________')
    r.font.size = Pt(10.5)


def _para(doc, text, size=12, indent=False):
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.line_spacing = 1.3
    if indent:
        p.paragraph_format.first_line_indent = Pt(21)
    r = p.add_run(text)
    r.font.size = Pt(size)
    return p


def _figure(doc, fig, base_dir):
    """图内嵌居中；本地无文件 → 占位（不允许空白）。"""
    local = fig.get('src') or ''
    path = local if os.path.isabs(local) else os.path.join(base_dir, local)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    if local and os.path.isfile(path):
        run = p.add_run()
        try:
            run.add_picture(path, width=Mm(80))
            return
        except Exception:
            pass
    r = p.add_run(f'【图缺失占位：{fig.get("id", "fig")}】')
    r.font.size = Pt(9)
    r.font.color.rgb = RGBColor(0xB4, 0x53, 0x09)


def _options(doc, opts):
    if not opts:
        return
    short = all(len(o.get('text_md') or '') <= 10 for o in opts) and len(opts) <= 4
    if short and len(opts) == 4:
        cols, rows = 4, 1
    else:
        cols, rows = 2, 2
    table = doc.add_table(rows=rows, cols=cols)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    for i, o in enumerate(opts[:rows * cols]):
        cell = table.cell(i // cols, i % cols)
        cell.text = ''
        p = cell.paragraphs[0]
        txt = (o.get('text_md') or '').strip()
        # 数据里可能已带 "A. " / "A．" 前缀，去掉避免「A． A. …」
        if re.match(r'^[A-H]\s*[.．、]', txt):
            txt = re.sub(r'^[A-H]\s*[.．、]\s*', '', txt)
        r = p.add_run(f"{o.get('key')}．{txt}")
        r.font.size = Pt(12)


def _answer_block(doc, q):
    ans = (q.get('answer') or {}).get('text_md') or ''
    ana = (q.get('analysis') or {}).get('text_md') or ''
    exp = (q.get('explanation') or {}).get('text_md') or ''
    for label, text in (('【答案】', ans), ('【分析】', ana), ('【详解】', exp)):
        _para(doc, f"{label}{text or '（略）'}", size=10.5)


def _answer_sheet(doc, irs):
    doc.add_page_break()
    _title(doc, '答题卡（题号 / 答案）')
    table = doc.add_table(rows=2, cols=len(irs) + 1)
    table.style = 'Table Grid'
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.cell(0, 0).text = '题号'
    table.cell(1, 0).text = '答案'
    for i, q in enumerate(irs):
        table.cell(0, i + 1).text = str(q.get('no'))
        table.cell(1, i + 1).text = ''
    for row in table.rows:
        for c in row.cells:
            c.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER


def build(irs, out_path, edition, base_dir):
    doc = Document()
    _setup(doc)
    paper = str(irs[0].get('source', {}).get('paper_id') or '')
    bad = {'', 'golden_dataset', 'g01'}
    _title(doc, paper if paper not in bad and not paper.startswith('g0') else '数学解答题训练')
    _info_bar(doc)
    for q in sorted(irs, key=lambda x: int(x.get('no') or 0)):
        _para(doc, f"{q.get('no')}．", size=12).runs[0].font.bold = True
        # 题干（按换行分段）
        text = (q.get('stem') or {}).get('text_md') or ''
        for seg in [s for s in text.split('\n') if s.strip()]:
            _para(doc, seg.strip())
        figs = {f['id']: f for f in q.get('figures') or []}
        for fid in (q.get('stem') or {}).get('figures') or []:
            if fid in figs:
                _figure(doc, figs[fid], base_dir)
        _options(doc, q.get('options') or [])
        for opt in q.get('options') or []:
            for fid in opt.get('figures') or []:
                if fid in figs:
                    _figure(doc, figs[fid], base_dir)
        if edition == 'solution':
            _answer_block(doc, q)
            for fid in (q.get('answer') or {}).get('figures') or []:
                if fid in figs:
                    _figure(doc, figs[fid], base_dir)
    if edition == 'student':
        _answer_sheet(doc, irs)
    doc.save(out_path)
    return out_path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\questions_ir.json')
    ap.add_argument('--out', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\docx')
    ap.add_argument('--single', action='store_true', help='只生成第一题单题样例')
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    irs = json.load(open(args.input, encoding='utf-8'))
    base_dir = os.path.dirname(os.path.abspath(args.input))
    sets = [('单题样例', irs[:1])] if args.single else [('全量', irs)]
    for tag, subset in sets:
        for edition, fname in (('solution', f'解析版_{tag}.docx'), ('student', f'学生版_{tag}.docx')):
            p = build(subset, os.path.join(args.out, fname), edition, base_dir)
            print(f'[ok] {p} ({len(subset)} 题, {edition})')


if __name__ == '__main__':
    main()
