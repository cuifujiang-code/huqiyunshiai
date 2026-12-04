# -*- coding: utf-8 -*-
"""
Word 版式模块：封面 / 目录 / 页眉页脚 / 中文标题与正文样式
════════════════════════════════════════════════════════════════════
从《浙南名校高三数学学习诊断报告》那版抽出来并**参数化**，
让任意一份诊断报告都能套用同一套专业版式。

⚠️ 踩过的坑：
  · rPr / pPr 子元素顺序必须符合 OOXML schema，否则 **Word 丢弃文字**
    （LibreOffice 却照常渲染 → 目视检查发现不了）
  · 页眉页脚要同时补：part 文件 + document.xml.rels + [Content_Types].xml + sectPr 引用
  · 封面页与目录页要插在 body 开头，且必须放在所有内容之前
"""

import re

C_DARK = '1F4E79'    # 主色 深蓝
C_MID = '2E74B5'     # 次级蓝
C_TEXT = '2F3E4E'    # 正文深灰
C_MUTED = '6B7A8C'   # 辅助灰
C_BAND = 'F5F9FD'    # 浅蓝底
C_LINE = 'D6E4F0'    # 表格内线

FONT_CN = '宋体'
FONT_CN_H = '微软雅黑'
FONT_EN = 'Cambria'
FONT_EN_H = 'Segoe UI'


def esc(t):
    return (str(t).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;'))


# ═══════════════════════════ 段落样式 ═══════════════════════════

def _styles_xml():
    """自定义段落样式（覆盖 Pandoc 默认的 Heading/BodyText）"""
    return {
        'Normal': f'''<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
  <w:name w:val="Normal"/><w:qFormat/>
  <w:pPr><w:spacing w:after="120" w:line="330" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr>
  <w:rPr><w:rFonts w:ascii="{FONT_EN}" w:hAnsi="{FONT_EN}" w:eastAsia="{FONT_CN}" w:cs="Times New Roman"/>
  <w:sz w:val="21"/><w:szCs w:val="21"/><w:color w:val="{C_TEXT}"/></w:rPr>
</w:style>''',

        'BodyText': f'''<w:style w:type="paragraph" w:styleId="BodyText">
  <w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:qFormat/>
  <w:pPr><w:spacing w:before="60" w:after="120" w:line="330" w:lineRule="auto"/>
  <w:ind w:firstLineChars="200" w:firstLine="420"/><w:jc w:val="both"/></w:pPr>
</w:style>''',

        'Compact': f'''<w:style w:type="paragraph" w:customStyle="1" w:styleId="Compact">
  <w:name w:val="Compact"/><w:basedOn w:val="BodyText"/><w:qFormat/>
  <w:pPr><w:spacing w:before="30" w:after="30" w:line="270" w:lineRule="auto"/>
  <w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="left"/></w:pPr>
  <w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr>
</w:style>''',

        'Heading1': f'''<w:style w:type="paragraph" w:styleId="Heading1">
  <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:qFormat/>
  <w:pPr><w:keepNext/><w:keepLines/>
    <w:pBdr><w:bottom w:val="single" w:sz="12" w:space="6" w:color="{C_DARK}"/></w:pBdr>
    <w:spacing w:before="420" w:after="220" w:line="300" w:lineRule="auto"/>
    <w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="left"/><w:outlineLvl w:val="0"/></w:pPr>
  <w:rPr><w:rFonts w:ascii="{FONT_EN_H}" w:hAnsi="{FONT_EN_H}" w:eastAsia="{FONT_CN_H}" w:cs="{FONT_EN_H}"/>
  <w:b/><w:color w:val="{C_DARK}"/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr>
</w:style>''',

        'Heading2': f'''<w:style w:type="paragraph" w:styleId="Heading2">
  <w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:qFormat/>
  <w:pPr><w:keepNext/><w:keepLines/>
    <w:spacing w:before="300" w:after="160" w:line="300" w:lineRule="auto"/>
    <w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="left"/><w:outlineLvl w:val="1"/></w:pPr>
  <w:rPr><w:rFonts w:ascii="{FONT_EN_H}" w:hAnsi="{FONT_EN_H}" w:eastAsia="{FONT_CN_H}" w:cs="{FONT_EN_H}"/>
  <w:b/><w:color w:val="{C_MID}"/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr>
</w:style>''',

        'Heading3': f'''<w:style w:type="paragraph" w:styleId="Heading3">
  <w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:qFormat/>
  <w:pPr><w:keepNext/><w:keepLines/>
    <w:spacing w:before="240" w:after="120" w:line="300" w:lineRule="auto"/>
    <w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="left"/><w:outlineLvl w:val="2"/></w:pPr>
  <w:rPr><w:rFonts w:ascii="{FONT_EN_H}" w:hAnsi="{FONT_EN_H}" w:eastAsia="{FONT_CN_H}" w:cs="{FONT_EN_H}"/>
  <w:b/><w:color w:val="{C_DARK}"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr>
</w:style>''',

        'Heading4': f'''<w:style w:type="paragraph" w:styleId="Heading4">
  <w:name w:val="heading 4"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:qFormat/>
  <w:pPr><w:keepNext/><w:keepLines/>
    <w:spacing w:before="200" w:after="100" w:line="300" w:lineRule="auto"/>
    <w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="left"/><w:outlineLvl w:val="3"/></w:pPr>
  <w:rPr><w:rFonts w:ascii="{FONT_EN_H}" w:hAnsi="{FONT_EN_H}" w:eastAsia="{FONT_CN_H}" w:cs="{FONT_EN_H}"/>
  <w:b/><w:color w:val="{C_MID}"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>
</w:style>''',

        'TOCHeading': f'''<w:style w:type="paragraph" w:customStyle="1" w:styleId="TOCHeading">
  <w:name w:val="TOC Heading"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:qFormat/>
  <w:pPr><w:keepNext/><w:spacing w:before="0" w:after="120" w:line="300" w:lineRule="auto"/>
  <w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/></w:pPr>
  <w:rPr><w:rFonts w:ascii="{FONT_EN_H}" w:hAnsi="{FONT_EN_H}" w:eastAsia="{FONT_CN_H}"/>
  <w:b/><w:color w:val="{C_DARK}"/><w:sz w:val="32"/><w:szCs w:val="32"/><w:spacing w:val="80"/></w:rPr>
</w:style>''',

        'ReportMeta': f'''<w:style w:type="paragraph" w:customStyle="1" w:styleId="ReportMeta">
  <w:name w:val="Report Meta"/><w:basedOn w:val="Normal"/><w:qFormat/>
  <w:pPr><w:spacing w:before="0" w:after="60" w:line="280" w:lineRule="auto"/>
  <w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/></w:pPr>
  <w:rPr><w:rFonts w:ascii="{FONT_EN}" w:hAnsi="{FONT_EN}" w:eastAsia="{FONT_CN}"/>
  <w:sz w:val="19"/><w:szCs w:val="19"/><w:color w:val="{C_MUTED}"/></w:rPr>
</w:style>''',
    }


def apply_paragraph_styles(styles_xml):
    """把自定义段落样式写进 styles.xml（同名 styleId 覆盖 Pandoc 默认）"""
    for sid, xml in _styles_xml().items():
        pat = (r'<w:style [^>]*w:styleId="%s"[^>]*>.*?</w:style>' % sid)
        import re as _re
        if _re.search(pat, styles_xml, _re.S):
            styles_xml = _re.sub(pat, lambda _m, x=xml: x, styles_xml, count=1, flags=_re.S)
        else:
            styles_xml = styles_xml.replace('</w:styles>', xml + '</w:styles>')
    return styles_xml


# ═══════════════════════════ 段落构造 ═══════════════════════════

def p_text(text, size=None, color=None, bold=False, align=None,
           space_before=0, space_after=80, shd=None, font_cn=None,
           spacing=None, indent=None, border_left=None, style=None):
    """构造一个段落（属性顺序严格按 OOXML schema）"""
    ppr = ['<w:pPr>']
    if style:
        ppr.append(f'<w:pStyle w:val="{style}"/>')
    if border_left:
        ppr.append(f'<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="{border_left}"/></w:pBdr>')
    if shd:
        ppr.append(f'<w:shd w:val="clear" w:color="auto" w:fill="{shd}"/>')
    ppr.append(f'<w:spacing w:before="{space_before}" w:after="{space_after}" w:line="300" w:lineRule="auto"/>')
    if indent:
        ppr.append(indent)
    if align:
        ppr.append(f'<w:jc w:val="{align}"/>')
    ppr.append('</w:pPr>')

    rpr = []
    if font_cn:
        rpr.append(f'<w:rFonts w:eastAsia="{font_cn}"/>')
    if bold:
        rpr.append('<w:b/>')
    if color:
        rpr.append(f'<w:color w:val="{color}"/>')
    if spacing:
        rpr.append(f'<w:spacing w:val="{spacing}"/>')
    if size:
        rpr.append(f'<w:sz w:val="{size}"/><w:szCs w:val="{size}"/>')
    rpr_xml = f'<w:rPr>{"".join(rpr)}</w:rPr>' if rpr else ''

    return (f'<w:p>{"".join(ppr)}<w:r>{rpr_xml}'
            f'<w:t xml:space="preserve">{esc(text)}</w:t></w:r></w:p>')


def page_break():
    return ('<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>'
            '</w:pPr><w:r><w:br w:type="page"/></w:r></w:p>')


# ═══════════════════════════ 封面 ═══════════════════════════

def cover_xml(cover):
    """
    封面页
    cover = {
      'title':    '高三数学学习诊断报告',
      'subtitle': '试卷1 · 试卷2',
      'meta':     [['考试名称', 'xxx'], ...],
      'metrics':  [['30 / 133', '总得分', '得分率 23%'], ...],   # 1~3 组，每组 3 项
      'footer':   '本报告由华祺云师AI 自动生成…',
    }
    """
    if not cover:
        return ''
    x = []
    x.append(p_text('', space_after=0))
    x.append(p_text('学 习 诊 断 报 告', size=26, color='FFFFFF', bold=True,
                    align='center', shd=C_DARK, space_before=120, space_after=120,
                    spacing=60))
    x.append(p_text('', space_after=0))
    if cover.get('subtitle'):
        x.append(p_text(cover['subtitle'], size=28, color=C_MUTED, align='center',
                        space_before=240, space_after=60, spacing=40))
    x.append(p_text(cover.get('title', '学习诊断报告'), size=46, color=C_DARK, bold=True,
                    align='center', space_after=100, font_cn=FONT_CN_H))
    # 分隔线
    x.append('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C7D3E0"/></w:pBdr>'
             '<w:spacing w:before="0" w:after="220" w:line="240" w:lineRule="auto"/>'
             '<w:ind w:left="1800" w:right="1800"/></w:pPr></w:p>')
    # 元信息
    for k, v in (cover.get('meta') or []):
        x.append(p_text(f'{k}：{v}', size=19, color=C_TEXT, align='center',
                        space_after=50, font_cn=FONT_CN))
    x.append(p_text('', space_after=60))
    # 关键指标卡
    metrics = cover.get('metrics') or []
    if metrics:
        x.append(metrics_table(metrics))
    if cover.get('footer'):
        x.append(p_text(cover['footer'], size=17, color=C_MUTED, align='center',
                        space_before=200, space_after=0))
    x.append(page_break())
    return ''.join(x)


def metrics_table(metrics):
    """封面关键指标卡（1×N 无边框表格，内容垂直居中）"""
    n = len(metrics)
    if n == 0:
        return ''
    w = 9070 // n
    cells = []
    for i, item in enumerate(metrics):
        big = item[0] if len(item) > 0 else ''
        label = item[1] if len(item) > 1 else ''
        sub = item[2] if len(item) > 2 else ''
        inner = []
        inner.append(p_text(big, size=32, color=C_DARK, bold=True, align='center',
                            space_before=60, space_after=0, font_cn=FONT_CN_H))
        inner.append(p_text(label, size=19, color=C_TEXT, align='center',
                            space_before=0, space_after=0, font_cn=FONT_CN))
        if sub:
            inner.append(p_text(sub, size=16, color=C_MUTED, align='center',
                                space_before=0, space_after=60, font_cn=FONT_CN))
        tcpr = (f'<w:tcPr><w:tcW w:w="{w}" w:type="dxa"/>'
                '<w:tcBorders>'
                '<w:top w:val="single" w:sz="4" w:space="0" w:color="C7D3E0"/>'
                '<w:left w:val="single" w:sz="4" w:space="0" w:color="C7D3E0"/>'
                '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="C7D3E0"/>'
                '<w:right w:val="single" w:sz="4" w:space="0" w:color="C7D3E0"/>'
                '</w:tcBorders>'
                '<w:shd w:val="clear" w:color="auto" w:fill="F5F9FD"/>'
                '<w:vAlign w:val="center"/></w:tcPr>')
        cells.append(f'<w:tc>{tcpr}{"".join(inner)}</w:tc>')
    grid = '<w:tblGrid>' + ''.join(f'<w:gridCol w:w="{w}"/>' for _ in metrics) + '</w:tblGrid>'
    tblpr = ('<w:tblPr><w:tblStyle w:val="Table"/><w:tblW w:w="9070" w:type="dxa"/>'
             '<w:tblLayout w:type="fixed"/>'
             '<w:tblLook w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" '
             'w:noHBand="1" w:noVBand="1" w:val="0000"/></w:tblPr>')
    return f'<w:tbl>{tblpr}{grid}<w:tr><w:trPr><w:cantSplit/></w:trPr>{"".join(cells)}</w:tr></w:tbl>'


# ═══════════════════════════ 目录 ═══════════════════════════

def toc_xml(items):
    """静态目录页（不用 TOC 域，避免打开时需手动更新域）"""
    if not items:
        return ''
    x = [p_text('目　　录', style='TOCHeading', space_after=120)]
    x.append('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="C7D3E0"/></w:pBdr>'
             '<w:spacing w:before="0" w:after="220" w:line="240" w:lineRule="auto"/>'
             '<w:ind w:left="1400" w:right="1400"/></w:pPr></w:p>')
    for it in items:
        title = it.get('title', '')
        sub = it.get('sub', '')
        x.append(
            '<w:p><w:pPr><w:keepNext/>'
            '<w:pBdr><w:left w:val="single" w:sz="12" w:space="6" w:color="' + C_MID + '"/></w:pBdr>'
            '<w:spacing w:before="140" w:after="20" w:line="280" w:lineRule="auto"/>'
            '<w:ind w:left="360" w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="left"/>'
            '</w:pPr>'
            '<w:r><w:rPr><w:rFonts w:eastAsia="' + FONT_CN_H + '"/><w:b/>'
            '<w:color w:val="' + C_DARK + '"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr>'
            '<w:t xml:space="preserve">' + esc(title) + '</w:t></w:r></w:p>')
        if sub:
            x.append(p_text(sub, size=18, color=C_MUTED, align='left', space_before=0,
                            space_after=60,
                            indent='<w:ind w:left="720" w:firstLineChars="0" w:firstLine="0"/>'))
    x.append(page_break())
    return ''.join(x)


# ═══════════════════════════ 页眉页脚 ═══════════════════════════

def header_xml(left_text, right_text):
    return f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:p><w:pPr>
  <w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="{C_LINE}"/></w:pBdr>
  <w:tabs><w:tab w:val="right" w:pos="8736"/></w:tabs>
  <w:spacing w:after="0" w:line="240" w:lineRule="auto"/>
</w:pPr>
<w:r><w:rPr><w:rFonts w:eastAsia="{FONT_CN}"/><w:sz w:val="17"/><w:szCs w:val="17"/><w:color w:val="{C_MUTED}"/></w:rPr>
<w:t xml:space="preserve">{esc(left_text)}</w:t></w:r>
<w:r><w:rPr><w:sz w:val="17"/></w:rPr><w:tab/></w:r>
<w:r><w:rPr><w:rFonts w:eastAsia="{FONT_CN}"/><w:sz w:val="17"/><w:szCs w:val="17"/><w:color w:val="{C_MUTED}"/></w:rPr>
<w:t xml:space="preserve">{esc(right_text)}</w:t></w:r>
</w:p></w:hdr>'''


def footer_xml(text):
    return f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
<w:r><w:rPr><w:rFonts w:eastAsia="{FONT_CN}"/><w:sz w:val="17"/><w:szCs w:val="17"/><w:color w:val="{C_MUTED}"/></w:rPr>
<w:t xml:space="preserve">{esc(text)}　·　第 </w:t></w:r>
<w:r><w:fldChar w:fldCharType="begin"/></w:r>
<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:rPr><w:sz w:val="17"/></w:rPr><w:t>1</w:t></w:r>
<w:r><w:fldChar w:fldCharType="end"/></w:r>
<w:r><w:rPr><w:rFonts w:eastAsia="{FONT_CN}"/><w:sz w:val="17"/><w:szCs w:val="17"/><w:color w:val="{C_MUTED}"/></w:rPr>
<w:t xml:space="preserve"> 页 / 共 </w:t></w:r>
<w:r><w:fldChar w:fldCharType="begin"/></w:r>
<w:r><w:instrText xml:space="preserve"> NUMPAGES </w:instrText></w:r>
<w:r><w:fldChar w:fldCharType="separate"/></w:r>
<w:r><w:rPr><w:sz w:val="17"/></w:rPr><w:t>1</w:t></w:r>
<w:r><w:fldChar w:fldCharType="end"/></w:r>
<w:r><w:rPr><w:rFonts w:eastAsia="{FONT_CN}"/><w:sz w:val="17"/><w:szCs w:val="17"/><w:color w:val="{C_MUTED}"/></w:rPr>
<w:t> 页</w:t></w:r>
</w:p></w:ftr>'''


def header_first_xml():
    return '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:p></w:hdr>'''


def footer_first_xml(text):
    return f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
<w:r><w:rPr><w:rFonts w:eastAsia="{FONT_CN}"/><w:sz w:val="16"/><w:szCs w:val="16"/><w:color w:val="{C_MUTED}"/></w:rPr>
<w:t xml:space="preserve">{esc(text)}</w:t></w:r>
</w:p></w:ftr>'''


SECT_PR = '''<w:sectPr>
  <w:headerReference w:type="first" r:id="rIdHdrFirst"/>
  <w:footerReference w:type="first" r:id="rIdFtrFirst"/>
  <w:headerReference w:type="default" r:id="rIdHdr"/>
  <w:footerReference w:type="default" r:id="rIdFtr"/>
  <w:pgSz w:w="11906" w:h="16838"/>
  <w:pgMar w:top="1418" w:right="1247" w:bottom="1418" w:left="1247" w:header="737" w:footer="737" w:gutter="0"/>
  <w:cols w:space="425"/><w:titlePg/><w:docGrid w:type="lines" w:linePitch="312"/>
</w:sectPr>'''

RELS_EXTRA = (
    '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Id="rIdHdr" Target="header1.xml"/>'
    '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Id="rIdHdrFirst" Target="header2.xml"/>'
    '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Id="rIdFtr" Target="footer1.xml"/>'
    '<Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Id="rIdFtrFirst" Target="footer2.xml"/>'
)

CT_EXTRA = (
    '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
    '<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
    '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
    '<Override PartName="/word/footer2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>'
)


def attach_header_footer(items, header_left, header_right, footer_text):
    """补齐页眉页脚：part + rels + content types + sectPr"""
    items['word/header1.xml'] = header_xml(header_left, header_right).encode('utf-8')
    items['word/header2.xml'] = header_first_xml().encode('utf-8')
    items['word/footer1.xml'] = footer_xml(footer_text).encode('utf-8')
    items['word/footer2.xml'] = footer_first_xml('华祺云师AI · 学习诊断中心').encode('utf-8')

    # document.xml.rels
    rels = items.get('word/_rels/document.xml.rels', b'').decode('utf-8')
    if 'rIdHdr' not in rels:
        rels = rels.replace('</Relationships>', RELS_EXTRA + '</Relationships>')
        items['word/_rels/document.xml.rels'] = rels.encode('utf-8')

    # [Content_Types].xml
    ct = items.get('[Content_Types].xml', b'').decode('utf-8')
    if 'header1.xml' not in ct:
        ct = ct.replace('</Types>', CT_EXTRA + '</Types>')
        items['[Content_Types].xml'] = ct.encode('utf-8')

    # document.xml → 替换 sectPr
    d = items['word/document.xml'].decode('utf-8')
    d = re.sub(r'<w:sectPr.*?</w:sectPr>', SECT_PR, d, count=1, flags=re.S)
    items['word/document.xml'] = d.encode('utf-8')
    return items
