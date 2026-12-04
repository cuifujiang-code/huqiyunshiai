#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成高考试卷母版 exam_template.docx（供 pandoc --reference-doc 使用）

要点：
- A4，上/下 2.5cm，左/右 2.2cm
- 正文宋体小四（12pt），1.5 倍行距
- 标题样式：一级 16pt 加粗居中，二级 14pt 加粗
- 页眉页脚不写入（避免 headerReference 悬空导致 Word 报错），由 8803 服务运行时注入
"""
import os
from docx import Document
from docx.shared import Cm, Pt
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml import parse_xml
from docx.oxml.ns import qn, nsdecls

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   '_templates', 'exam_template.docx')

FONT_CN = '宋体'
FONT_EN = 'Times New Roman'


def set_style_font(style, size_pt, bold=False, align=None):
    style.font.name = FONT_EN
    style.font.size = Pt(size_pt)
    style.font.bold = bold
    rpr = style.element.get_or_add_rPr()
    rfonts = rpr.find(qn('w:rFonts'))
    if rfonts is None:
        rfonts = rpr.makeelement(qn('w:rFonts'), {})
        rpr.append(rfonts)
    rfonts.set(qn('w:ascii'), FONT_EN)
    rfonts.set(qn('w:hAnsi'), FONT_EN)
    rfonts.set(qn('w:eastAsia'), FONT_CN)
    if align is not None:
        style.paragraph_format.alignment = align


def main():
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    doc = Document()

    # ---- 页面设置：A4 + 高考常用边距 ----
    sec = doc.sections[0]
    sec.page_width = Cm(21.0)
    sec.page_height = Cm(29.7)
    sec.top_margin = Cm(2.5)
    sec.bottom_margin = Cm(2.5)
    sec.left_margin = Cm(2.2)
    sec.right_margin = Cm(2.2)
    sec.header_distance = Cm(1.2)
    sec.footer_distance = Cm(1.2)

    # ---- 正文样式：宋体小四、1.5 倍行距、段后 4pt ----
    normal = doc.styles['Normal']
    set_style_font(normal, 12, bold=False)
    normal.paragraph_format.line_spacing = 1.5
    normal.paragraph_format.space_after = Pt(4)
    normal.paragraph_format.space_before = Pt(0)

    # ---- 标题样式 ----
    try:
        h1 = doc.styles['Heading 1']
        set_style_font(h1, 16, bold=True, align=WD_ALIGN_PARAGRAPH.CENTER)
        h1.paragraph_format.space_before = Pt(6)
        h1.paragraph_format.space_after = Pt(8)
        h1.paragraph_format.line_spacing = 1.2
    except KeyError:
        pass

    try:
        h2 = doc.styles['Heading 2']
        set_style_font(h2, 14, bold=True)
        h2.paragraph_format.space_before = Pt(8)
        h2.paragraph_format.space_after = Pt(4)
        h2.paragraph_format.line_spacing = 1.3
    except KeyError:
        pass

    # ---- 表格样式：均分列宽由 pandoc pipe table + beautify_tables 保证 ----
    try:
        table_style = doc.styles['Table Grid']
        set_style_font(table_style, 11, bold=False)
    except KeyError:
        pass

    # ---- 解析样式：浅灰底纹 + 左缩进 + 左侧灰线，与原题明确区分 ----
    analysis = doc.styles.add_style('Analysis', WD_STYLE_TYPE.PARAGRAPH)
    analysis.base_style = doc.styles['Normal']
    set_style_font(analysis, 10.5, bold=False)
    analysis.paragraph_format.left_indent = Cm(0.6)
    analysis.paragraph_format.right_indent = Cm(0.2)
    analysis.paragraph_format.space_before = Pt(2)
    analysis.paragraph_format.space_after = Pt(4)
    analysis.paragraph_format.line_spacing = 1.4

    ppr = analysis.element.get_or_add_pPr()
    ppr.insert_element_before(
        parse_xml(f'<w:pBdr {nsdecls("w")}><w:left w:val="single" w:sz="18" w:space="6" w:color="BFBFBF"/></w:pBdr>'),
        'w:shd', 'w:tabs', 'w:suppressAutoHyphens', 'w:kinsoku', 'w:wordWrap',
        'w:overflowPunct', 'w:topLinePunct', 'w:autoSpaceDE', 'w:autoSpaceDN',
        'w:bidi', 'w:adjustRightInd', 'w:snapToGrid', 'w:spacing', 'w:ind',
        'w:contextualSpacing', 'w:mirrorIndents', 'w:suppressOverlap', 'w:jc',
        'w:textDirection', 'w:textAlignment', 'w:textboxTightWrap',
        'w:outlineLvl', 'w:divId', 'w:cnfStyle', 'w:rPr', 'w:sectPr', 'w:pPrChange',
    )
    ppr.insert_element_before(
        parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="F7F7F7"/>'),
        'w:tabs', 'w:suppressAutoHyphens', 'w:kinsoku', 'w:wordWrap',
        'w:overflowPunct', 'w:topLinePunct', 'w:autoSpaceDE', 'w:autoSpaceDN',
        'w:bidi', 'w:adjustRightInd', 'w:snapToGrid', 'w:spacing', 'w:ind',
        'w:contextualSpacing', 'w:mirrorIndents', 'w:suppressOverlap', 'w:jc',
        'w:textDirection', 'w:textAlignment', 'w:textboxTightWrap',
        'w:outlineLvl', 'w:divId', 'w:cnfStyle', 'w:rPr', 'w:sectPr', 'w:pPrChange',
    )

    # reference-doc 的正文内容不会进入输出，仅需一个占位段落
    p = doc.add_paragraph('（试卷母版占位，导出时由 pandoc 替换正文）')
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER

    doc.save(OUT)
    size = os.path.getsize(OUT)
    print(f'TEMPLATE_SAVED={OUT}')
    print(f'TEMPLATE_BYTES={size}')


if __name__ == '__main__':
    main()
