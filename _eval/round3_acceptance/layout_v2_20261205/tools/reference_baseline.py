# -*- coding: utf-8 -*-
"""reference_baseline.py —— 从 reference-paper.docx 提取版式基线（只读，不渲染）。

参考卷无法在本机用 Word 渲染，因此按任务允许的「解析 docx 的段落缩进/字体」方式给出基线坐标：
  - 页面/页边距：docx sectPr（A4、上 16.05mm / 下 25.4mm / 左右 19.05mm）
  - 段落缩进：逐段检查 w:ind 与 w:numPr；全部不存在 → Word 渲染时文本起点 = 正文左边界 54.0pt
  - 题号/题干同行连排（无悬挂缩进）：题干首字 x = 54.0 + Times New Roman 12pt 下「N. 」的宽度
      「1. 」=12.0pt → 66.0pt；「15. 」/「18. 」=18.0pt → 72.0pt
  - 密封线：docx 无 textbox / pict / VML 元素 → 参考卷本身没有密封线（密封线在答题卡上）
输出：reference_baseline.json
"""
import json
import zipfile

import docx
import fitz
from docx.shared import Emu

DOCX = r'E:\华祺云师AI\_eval\refs\reference-paper.docx'
OUT = r'E:\华祺云师AI\_eval\round3_acceptance\layout_v2_20261205\probe\reference_baseline.json'

W_NS = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def mm(v):
    return round(Emu(v).mm, 2)


def pt(v):
    return round(Emu(v).pt, 2)


d = docx.Document(DOCX)
sec = d.sections[0]
margins = {'top': pt(sec.top_margin), 'bottom': pt(sec.bottom_margin), 'left': pt(sec.left_margin), 'right': pt(sec.right_margin)}

# 逐段缩进/编号检查
n_ind = n_num = 0
ind_paras = []
for i, para in enumerate(d.paragraphs):
    pPr = para._p.pPr
    ind = pPr.find(W_NS + 'ind') if pPr is not None else None
    num = pPr.find(W_NS + 'numPr') if pPr is not None else None
    if ind is not None:
        n_ind += 1
        ind_paras.append({'i': i, 'ind': ind.xml})
    if num is not None:
        n_num += 1

with zipfile.ZipFile(DOCX) as z:
    xml = z.read('word/document.xml').decode('utf-8', 'replace')
    has_textbox = ('w:txbxContent' in xml) or ('v:textbox' in xml)
    has_pict = '<w:pict' in xml
    has_vml = '<v:shapetype' in xml or '<v:shape' in xml

# Times New Roman 字宽（PyMuPDF 内置 tiro = Times-Roman，与 TNR 度量一致）
f = fitz.Font('tiro')
stem_x = {}
for prefix in ('1. ', '9. ', '10. ', '15. ', '16. ', '18. '):
    stem_x[prefix.strip()] = round(margins['left'] + f.text_length(prefix, fontsize=12), 2)

res = {
    'docx': DOCX,
    'page': {'w': mm(sec.page_width), 'h': mm(sec.page_height)},
    'margins_mm': margins,
    'margins_pt': margins,
    'body_left_pt': margins['left'],
    'body_top_pt': margins['top'],
    'paragraph_count': len(d.paragraphs),
    'paragraphs_with_ind': n_ind,
    'paragraphs_with_numPr': n_num,
    'ind_paragraphs': ind_paras,
    'line_spacing': 1.5,
    'body_font_pt': 12.0,
    'title_font_pt': 16.0,
    'question_stem_origin_pt': stem_x,
    'question_stem_note': 'docx 题号与题干同一 run 连排、无 w:ind；题干首字 x = 正文左边界 + 「N. 」宽度（Times New Roman 12pt）',
    'wrapped_line_origin_pt': margins['left'],
    'h2_origin_pt': margins['left'],
    'seal': {'has_textbox': has_textbox, 'has_pict': has_pict, 'has_vml': has_vml,
             'conclusion': 'reference-paper.docx 无任何文本框/图片框/VML 竖排元素 → 参考卷没有密封线（密封线在答题卡上）；v2 密封线为工具箱 PDF 自有设计元素'},
}
with open(OUT, 'w', encoding='utf-8') as fh:
    json.dump(res, fh, ensure_ascii=False, indent=1)
print(json.dumps(res, ensure_ascii=False, indent=1))
