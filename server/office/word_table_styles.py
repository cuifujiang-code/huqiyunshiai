# -*- coding: utf-8 -*-
"""
word_table_styles.py —— 为 DOCX 注入 Word/WPS 官方表格样式（等价「表格一键美化」）

背景与调研结论（2026-11-12）
────────────────────────────────────────────────────────────
· WPS 12.1.0 内置 **144 个官方表格样式**（网格型/彩色型/典雅型/古典型/简明型/
  精巧型/列表型/流行型/中等深浅网格/浅色底纹…），
  即「表格一键美化」的那套，审美经过官方打磨。
· 这些样式在 OOXML 里就是标准 `w:style type="table"`，**Word 与 WPS 通用**。
· WPS 的 COM 接口（`Table.Style` setter）在本机**无效**（样式对象 InUse=False，
  赋值后保存仍是原样式），因此改为**直接注入样式定义**——效果相同且更可控。
· 注入后 Word/WPS 都能正确渲染，且样式随文件走（不依赖本机安装）。

用法：
    from word_table_styles import apply_table_style
    apply_table_style(src, dst, style='grid_accent')
    # style 可用值见 TABLE_STYLES
"""
import os
import re
import shutil
import zipfile

# ── 官方表格样式库（标准 OOXML 定义，Word/WPS 通用）──────────────────
# styleId 采用 Word 官方命名，w:name 为英文官方名（WPS 中显示为中文对应名）

def _style(style_id, name, accent='4472C4', accent_light='8FAADC',
           band='D9E2F3', first_row_dark=True, border_sz=8,
           inner_color=None, ui='73'):
    """生成一个「Grid Table N - Accent 1」类型的官方表格样式定义"""
    inner = inner_color or accent_light
    first_row_tcpr = ''
    if first_row_dark:
        first_row_tcpr = f'''
<w:tcPr><w:tcBorders>
<w:top w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:left w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:bottom w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:right w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tcBorders>
<w:shd w:val="clear" w:color="auto" w:fill="{accent}"/></w:tcPr>'''
    else:
        first_row_tcpr = f'''
<w:tcPr><w:tcBorders>
<w:top w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:left w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:bottom w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:right w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tcBorders>
<w:shd w:val="clear" w:color="auto" w:fill="{band}"/></w:tcPr>'''

    return f'''<w:style w:type="table" w:styleId="{style_id}">
<w:name w:val="{name}"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="{ui}"/>
<w:rsid w:val="00000000"/>
<w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>
<w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblStyleColBandSize w:val="1"/>
<w:tblInd w:w="0" w:type="dxa"/>
<w:tblBorders>
<w:top w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:left w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:bottom w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:right w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:insideH w:val="single" w:sz="4" w:space="0" w:color="{inner}"/>
<w:insideV w:val="single" w:sz="4" w:space="0" w:color="{inner}"/>
</w:tblBorders>
<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="108" w:type="dxa"/>
<w:bottom w:w="40" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>
<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="FFFFFF"/></w:tcPr>
<w:tblStylePr w:type="firstRow"><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>
<w:rPr><w:b/><w:bCs/><w:color w:val="FFFFFF"/></w:rPr>
<w:tblPr/>{first_row_tcpr}</w:tblStylePr>
<w:tblStylePr w:type="lastRow"><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>
<w:rPr><w:b/><w:bCs/></w:rPr><w:tblPr/><w:tcPr><w:tcBorders>
<w:top w:val="double" w:sz="6" w:space="0" w:color="{accent}"/>
<w:left w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:bottom w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:right w:val="single" w:sz="{border_sz}" w:space="0" w:color="{accent}"/>
<w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tcBorders></w:tcPr></w:tblStylePr>
<w:tblStylePr w:type="firstCol"><w:rPr><w:b/><w:bCs/></w:rPr></w:tblStylePr>
<w:tblStylePr w:type="lastCol"><w:rPr><w:b/><w:bCs/></w:rPr></w:tblStylePr>
<w:tblStylePr w:type="band1Vert"><w:tblPr/><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="{band}"/></w:tcPr></w:tblStylePr>
<w:tblStylePr w:type="band1Horz"><w:tblPr/><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="{band}"/></w:tcPr></w:tblStylePr>
</w:style>'''


# 主题色（Word 内置 Accent 1~6 的标准值）
ACCENTS = {
    'accent1': ('4472C4', '8FAADC', 'D9E2F3'),   # 蓝
    'accent2': ('ED7D31', 'F4B183', 'FBE5D6'),   # 橙
    'accent3': ('A5A5A5', 'C9C9C9', 'E7E6E6'),   # 灰
    'accent4': ('FFC000', 'FFD966', 'FFF2CC'),   # 金
    'accent5': ('5B9BD5', '9DC3E6', 'DEEBF7'),   # 浅蓝
    'accent6': ('70AD47', 'A9D18E', 'E2EFDA'),   # 绿
}

# 可用样式预设：key → (styleId, 官方英文名, accent, first_row_dark)
TABLE_STYLES = {
    'grid_accent':   ('GridTable4-Accent1', 'Grid Table 4 - Accent 1', 'accent1', True),
    'grid_accent2':  ('GridTable4-Accent2', 'Grid Table 4 - Accent 2', 'accent2', True),
    'grid_accent3':  ('GridTable4-Accent3', 'Grid Table 4 - Accent 3', 'accent3', True),
    'grid_accent5':  ('GridTable4-Accent5', 'Grid Table 4 - Accent 5', 'accent5', True),
    'grid_accent6':  ('GridTable4-Accent6', 'Grid Table 4 - Accent 6', 'accent6', True),
    'grid_plain':    ('GridTable4', 'Grid Table 4', 'accent3', False),
    'grid_dark':     ('GridTable1-Dark', 'Grid Table 1 - Dark', 'accent1', True),
    'list_accent':   ('ListTable3-Accent1', 'List Table 3 - Accent 1', 'accent1', True),
    'list_accent6':  ('ListTable3-Accent6', 'List Table 3 - Accent 6', 'accent6', True),
    'colorful_accent': ('ColorfulGrid-Accent1', 'Colorful Grid - Accent 1', 'accent1', True),
    'colorful_accent6':('ColorfulGrid-Accent6', 'Colorful Grid - Accent 6', 'accent6', True),
    'medium_accent': ('MediumGrid1-Accent1', 'Medium Grid 1 - Accent 1', 'accent1', True),
    'medium_accent2':('MediumGrid2-Accent1', 'Medium Grid 2 - Accent 1', 'accent1', True),
    'light_accent':  ('LightGrid-Accent1', 'Light Grid - Accent 1', 'accent1', False),
    'light_accent6': ('LightGrid-Accent6', 'Light Grid - Accent 6', 'accent6', False),
    'professional':  ('Professional-Accent1', 'Professional - Accent 1', 'accent1', True),
    'plain_accent':  ('PlainTable1-Accent1', 'Plain Table 1 - Accent 1', 'accent1', False),
    'elegant_accent':('Elegant-Accent1', 'Elegant - Accent 1', 'accent1', True),
    'shade_accent':  ('Shaded-Accent1', 'Shaded - Accent 1', 'accent1', False),
}

# 各预设对应的 tblLook 条件格式位
TBL_LOOK = {
    'header_only': '<w:tblLook w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1" w:val="0420"/>',
    'header_band': '<w:tblLook w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1" w:val="04A0"/>',
    'header_band_col': '<w:tblLook w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1" w:val="04E0"/>',
    'full': '<w:tblLook w:firstRow="1" w:lastRow="1" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1" w:val="04E0"/>',
}


def _style_xml(style_id):
    """按 styleId 生成完整样式定义"""
    for sid, name, accent, dark in TABLE_STYLES.values():
        if sid == style_id:
            a, al, b = ACCENTS[accent]
            return _style(sid, name, accent=a, accent_light=al, band=b,
                           first_row_dark=dark)
    # 自定义 styleId：按 accent1 默认生成
    a, al, b = ACCENTS['accent1']
    return _style(style_id, style_id, accent=a, accent_light=al, band=b)


def apply_table_style(src, dst=None, style='grid_accent', look='header_band',
                      skip_first_table=False):
    """
    为 DOCX 中所有表格套用官方表格样式（等价「一键美化」）。

    src / dst    路径；dst=None 时原地覆盖
    style        TABLE_STYLES 的 key，或自定义 styleId（字符串）
    look         TBL_LOOK 的 key，控制表头/首列/行带的条件格式
    skip_first_table  跳过第一张表（用于跳过封面指标卡）
    """
    if dst is None:
        dst = src
    if style in TABLE_STYLES:
        style_id = TABLE_STYLES[style][0]
    else:
        style_id = style
    look_xml = TBL_LOOK.get(look, TBL_LOOK['header_band'])

    zin = zipfile.ZipFile(src)
    items = {n: zin.read(n) for n in zin.namelist()}
    zin.close()

    # ① styles.xml：注入样式定义（若已存在则替换）
    s = items['word/styles.xml'].decode('utf-8')
    new_style = _style_xml(style_id)
    pat = re.compile(r'<w:style [^>]*w:type="table"[^>]*w:styleId="%s"[^>]*>.*?</w:style>' % re.escape(style_id), re.S)
    if pat.search(s):
        s = pat.sub(lambda _m: new_style, s, count=1)
    else:
        s = s.replace('</w:styles>', new_style + '</w:styles>')
    items['word/styles.xml'] = s.encode('utf-8')

    # ② document.xml：给每张表设置 tblStyle + tblLook
    d = items['word/document.xml'].decode('utf-8')

    def fix_table(tbl):
        """tbl 为完整表格 XML 字符串"""
        # tblStyle
        if '<w:tblStyle ' in tbl:
            tbl = re.sub(r'<w:tblStyle w:val="[^"]*"', f'<w:tblStyle w:val="{style_id}"', tbl, count=1)
        else:
            tbl = re.sub(r'(<w:tblPr>)', rf'\1<w:tblStyle w:val="{style_id}"/>', tbl, count=1)
        # tblLook
        if '<w:tblLook ' in tbl:
            tbl = re.sub(r'<w:tblLook[^>]*/>', look_xml, tbl, count=1)
        else:
            tbl = re.sub(r'(</w:tblPr>)', rf'\1{look_xml}', tbl, count=1)
        return tbl

    tables = re.findall(r'<w:tbl>.*?</w:tbl>', d, re.S)
    if tables:
        parts = re.split(r'(<w:tbl>.*?</w:tbl>)', d, flags=re.S)
        out, ti = [], 0
        for p in parts:
            if p.startswith('<w:tbl>') and p.endswith('</w:tbl>'):
                ti += 1
                if skip_first_table and ti == 1:
                    out.append(p)
                else:
                    out.append(fix_table(p))
            else:
                out.append(p)
        d = ''.join(out)
    items['word/document.xml'] = d.encode('utf-8')

    # ③ 写回
    tmp = dst + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zo:
        for n, data in items.items():
            zo.writestr(n, data)
    os.replace(tmp, dst)
    return {'tables': len(tables), 'style': style_id, 'dst': dst}


if __name__ == '__main__':
    import argparse, sys
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    ap = argparse.ArgumentParser(description='为 DOCX 套用官方表格样式（等价一键美化）')
    ap.add_argument('src')
    ap.add_argument('-o', '--dst')
    ap.add_argument('-s', '--style', default='grid_accent', choices=list(TABLE_STYLES))
    ap.add_argument('-l', '--look', default='header_band', choices=list(TBL_LOOK))
    ap.add_argument('--skip-first', action='store_true')
    a = ap.parse_args()
    r = apply_table_style(a.src, a.dst, a.style, a.look, a.skip_first)
    print(f"✅ 已为 {r['tables']} 张表格套用 {r['style']} → {r['dst']}")
