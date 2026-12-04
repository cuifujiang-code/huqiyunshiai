#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""build_paper_ir.py v2 — 读组卷 IR → 解析版/学生版 docx（A 侧组卷流程）。

标准（按最新要求）：
  A4；页边距 左右 20mm / 上下 17mm；标题 15pt 居中；信息栏 10.5pt（含学校）；
  行距 1.5；题号「n．」全角；选项短(≤10字) 4 列 / 长 2×2；图内嵌居中（本地资产）；缺图显示占位；
  页脚「试卷第X页（共N页）」；解析版每题【答案】【分析】【详解】；学生版无答案，卷末题号/答案表。
公式：用 pandoc 转成 Word 原生 OMML（双击可编辑），不再裸奔 $...$。
"""
import argparse
import json
import os
import re

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Mm, Pt, RGBColor

import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from latex_omml import latex_list_to_omml  # noqa: E402

MATH_RE = re.compile(r'\$\$(.+?)\$\$|\$(.+?)\$', re.S)


def _field(paragraph, instr):
    r = paragraph.add_run()
    fld = OxmlElement('w:fldSimple')
    fld.set(qn('w:instr'), instr)
    t = OxmlElement('w:t')
    fld.append(t)
    r._r.append(fld)


def _footer(doc):
    p = doc.sections[0].footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.add_run('试卷第 ')
    _field(p, ' PAGE ')
    p.add_run(' 页（共 ')
    _field(p, ' NUMPAGES ')
    p.add_run(' 页）')
    for r in p.runs:
        r.font.size = Pt(9)


def _setup(doc):
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Mm(210), Mm(297)
    sec.left_margin, sec.right_margin = Mm(20), Mm(20)   # 左右 20mm
    sec.top_margin, sec.bottom_margin = Mm(17), Mm(17)   # 上下 17mm
    _footer(doc)


def _base(p, size=12, spacing=1.5):
    p.paragraph_format.line_spacing = spacing
    p.paragraph_format.space_after = Pt(3)
    return p


def collect_formulas(irs):
    out = []
    def scan(t):
        for m in MATH_RE.finditer(t or ''):
            s = m.group(1) or m.group(2)
            if s and s.strip():
                out.append(s.strip())
    for q in irs:
        scan((q.get('stem') or {}).get('text_md'))
        for o in q.get('options') or []:
            scan(o.get('text_md'))
        for field in ('answer', 'analysis', 'explanation'):
            scan((q.get(field) or {}).get('text_md'))
    return out


def _add_rich(p, text, omml_map, size=12):
    pos = 0
    for m in MATH_RE.finditer(text or ''):
        if m.start() > pos:
            r = p.add_run(text[pos:m.start()])
            r.font.size = Pt(size)
        latex = (m.group(1) or m.group(2) or '').strip()
        xml = omml_map.get(latex)
        if xml:
            p._p.append(parse_xml(xml))
        else:
            r = p.add_run(latex)
            r.font.size = Pt(size)
        pos = m.end()
    if pos < len(text or ''):
        r = p.add_run(text[pos:])
        r.font.size = Pt(size)


def _para(doc, text, omml_map, size=12, bold=False, center=False, indent_first=False):
    p = doc.add_paragraph()
    _base(p, size)
    if center:
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    if indent_first:
        p.paragraph_format.first_line_indent = Pt(21)
    if bold:
        # 题号行：整段 bold（公式仍按 OMML 插入）
        _add_rich(p, text, omml_map, size)
        for r in p.runs:
            r.font.bold = True
    else:
        _add_rich(p, text, omml_map, size)
    return p


def _title(doc, text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(text)
    r.font.size = Pt(15)
    r.font.bold = True


def _info_bar(doc):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run('学校：____________　姓名：____________　班级：____________　考号：____________')
    r.font.size = Pt(10.5)


def _figure(doc, fig, base_dir):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    src = fig.get('src') or ''
    placeholder = bool(fig.get('placeholder')) or not src
    path = src if os.path.isabs(src) else os.path.join(base_dir, src)
    if not placeholder and os.path.isfile(path):
        try:
            p.add_run().add_picture(path, width=Mm(80))
            return
        except Exception:
            pass
    r = p.add_run(f'【图缺失占位：{fig.get("id", "fig")}】')
    r.font.size = Pt(9)
    r.font.color.rgb = RGBColor(0xB4, 0x53, 0x09)


def _options(doc, opts, omml_map):
    if not opts:
        return
    short = all(len(o.get('text_md') or '') <= 10 for o in opts) and len(opts) <= 4
    cols, rows = (4, 1) if (short and len(opts) == 4) else (2, 2)
    table = doc.add_table(rows=rows, cols=cols)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, o in enumerate(opts[:rows * cols]):
        cell = table.cell(i // cols, i % cols)
        cell.text = ''
        p = _base(cell.paragraphs[0], 12)
        txt = (o.get('text_md') or '').strip()
        if re.match(r'^[A-H]\s*[.．、]', txt):
            txt = re.sub(r'^[A-H]\s*[.．、]\s*', '', txt)
        r = p.add_run(f"{o.get('key')}．")
        r.font.size = Pt(12)
        _add_rich(p, txt, omml_map, 12)


def _answer_block(doc, q, omml_map):
    for label, field in (('【答案】', 'answer'), ('【分析】', 'analysis'), ('【详解】', 'explanation')):
        text = (q.get(field) or {}).get('text_md') or ''
        _para(doc, f'{label}{text or "（略）"}', omml_map, size=10.5)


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


def build(irs, out_path, edition, base_dir, paper_title):
    omml_map = {}
    try:
        omml_map = latex_list_to_omml(collect_formulas(irs))
    except Exception as e:  # noqa: BLE001
        print('[warn] OMML 转换失败，公式退化为文本：', str(e)[:120])
    doc = Document()
    _setup(doc)
    _title(doc, paper_title)
    _info_bar(doc)
    for q in sorted(irs, key=lambda x: int(x.get('no') or 0)):
        _para(doc, f"{q.get('no')}．", omml_map, bold=True)
        stem_segs = [s for s in ((q.get('stem') or {}).get('text_md') or '').split('\n') if s.strip()]
        for si, seg in enumerate(stem_segs):
            seg = seg.strip()
            # 去掉内容里自带的题号（与上面的「n．」重复）与 OCR 图片占位标记
            seg = re.sub(r'^\s*\d{1,3}\s*[.．、]\s*', '', seg) if si == 0 else seg
            seg = re.sub(r'\[图片\s*[:：]?\s*\d+\]', '', seg)
            if seg:
                _para(doc, seg, omml_map)
        figs = {f['id']: f for f in q.get('figures') or []}
        for fid in (q.get('stem') or {}).get('figures') or []:
            if fid in figs:
                _figure(doc, figs[fid], base_dir)
        _options(doc, q.get('options') or [], omml_map)
        for opt in q.get('options') or []:
            for fid in opt.get('figures') or []:
                if fid in figs:
                    _figure(doc, figs[fid], base_dir)
        if edition == 'solution':
            _answer_block(doc, q, omml_map)
            for fid in (q.get('answer') or {}).get('figures') or []:
                if fid in figs:
                    _figure(doc, figs[fid], base_dir)
    if edition == 'student':
        _answer_sheet(doc, irs)
    doc.save(out_path)
    return out_path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\questions_ir_paper18.json')
    ap.add_argument('--out', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\docx')
    ap.add_argument('--paper', default='数学作业卷')
    ap.add_argument('--allow-docx', action='store_true',
                    help='默认停用 docx 输出（交 W 渲染器）；仅历史/对照验证时显式开启')
    args = ap.parse_args()
    if not args.allow_docx:
        print('[disabled] build_paper_ir 的 docx 输出已停用（用户指令：只保留 IR 产线，docx 交 W 渲染器）。')
        print('          IR 产线脚本：ir_migrate.py / ir_extract_figures.py / ir_fetch_assets.py；')
        print('          需要历史对照请显式加 --allow-docx。')
        return
    os.makedirs(args.out, exist_ok=True)
    irs = json.load(open(args.input, encoding='utf-8'))
    base_dir = os.path.dirname(os.path.abspath(args.input))
    paper_title = irs[0].get('source', {}).get('paper_id') or args.paper
    if not paper_title or paper_title in ('golden_dataset',) or str(paper_title).startswith('g0'):
        paper_title = args.paper
    for edition, fname in (('solution', '解析版.docx'), ('student', '学生版.docx')):
        p = build(irs, os.path.join(args.out, fname), edition, base_dir, paper_title)
        print(f'[ok] {p} ({len(irs)} 题, {edition}, OMML formulas={len(latex_list_to_omml(collect_formulas(irs)))} )')


if __name__ == '__main__':
    main()
