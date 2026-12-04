# -*- coding: utf-8 -*-
"""
wps_table_style.py —— 用 WPS 官方表格样式库美化 DOCX 表格

为什么用这个而不是自己写 XML 样式：
  · WPS/Word 内置 **144 个官方表格样式**（网格型/彩色型/典雅型/古典型/简明型/
    精巧型/列表型/流行型/中等深浅网格/浅色底纹…），
    就是「表格一键美化」用的那套，审美经过官方打磨
  · 通过 COM 调用 **零开发成本**，样式还会被写进 docx，Word 打开即生效
  · 自己手写 tblStyle 只能还原配色，做不出官方的边框/阴影/字号层次

用法：
    from wps_table_style import beautify_tables
    beautify_tables(src_docx, dst_docx, style='网格型 4', banded=True)

能力清单（调研于 2026-11-12）：
    WPS 路径  C:/Users/Administrator/AppData/Local/Kingsoft/WPS Office/12.1.0.29158/office6/wps.exe
    COM ProgID KWPS.Application（已接管 Word.Application，两者返回版本都是 12.0）
    pywin32   需 pip install pywin32 -i https://mirrors.aliyun.com/pypi/simple/
"""
import os
import sys
import shutil

sys.stdout.reconfigure(encoding='utf-8', errors='replace')

# ── 现成能力清单 ───────────────────────────────────────────────────
# WPS 内置表格样式名（39 组 144 个），由 doc.Styles(Type=3) 枚举得到
# 常用的报告/文档友好样式：
TABLE_STYLE_PRESETS = {
    # key          → (WPS 样式名, 说明)
    'grid_accent': ('网格型 4', '网格 + 强调色，最接近 WPS 一键美化默认效果'),
    'grid_plain':  ('网格型', '纯网格线，克制稳重'),
    'list_accent': ('列表型 4', '列表型 + 强调色，适合多行明细表'),
    'shade_accent': ('中等深浅底纹 1 - 强调文字颜色 4', '表头有底色，行间有浅带'),
    'light_grid':  ('浅色网格', '浅色网格线，视觉柔和'),
    'colorful':    ('彩色型 1', '彩色表头，活泼'),
    'elegant':     ('典雅型', '典雅，适合正式报告'),
    'classic':     ('古典型 1', '古典风格'),
    'simple':      ('简明型 1', '简洁'),
    'fancy':       ('精巧型 1', '精巧'),
    'list_plain':  ('列表型', '简洁列表'),
    'professional':('专业型', '专业'),
    'web':         ('网页型 1', '网页风格'),
}

WPS_PROGIDS = ['KWPS.Application', 'Word.Application']  # WPS 已接管 Word COM


def _connect():
    """连接 WPS（优先 KWPS，失败则退回 Word.Application——本机已被 WPS 接管）"""
    import win32com.client as w
    last = None
    for pid in WPS_PROGIDS:
        try:
            app = w.Dispatch(pid)
            return app, pid
        except Exception as e:
            last = e
    raise RuntimeError(f'无法连接 WPS/Word COM：{last}')


def list_table_styles(docx_path=None):
    """列出 WPS 内置的全部表格样式（名称 + 是否存在）"""
    import win32com.client as w
    app, pid = _connect()
    app.Visible = False
    app.DisplayAlerts = 0
    doc = None
    tmp = None
    try:
        if docx_path and os.path.exists(docx_path):
            doc = app.Documents.Open(docx_path)
        else:
            doc = app.Documents.Add()
        styles = doc.Styles
        out = []
        for i in range(1, styles.Count + 1):
            try:
                st = styles.Item(i)
                if st.Type == 3:      # wdStyleTypeTable
                    out.append(st.NameLocal)
            except Exception:
                pass
        return out
    finally:
        if doc is not None:
            try: doc.Close(0)
            except Exception: pass
        try: app.Quit()
        except Exception: pass


def beautify_tables(src, dst=None, style='网格型 4', banded=True,
                    header_row=True, first_col=False, last_row=False,
                    autofit=True, apply_to_all=True):
    """
    用 WPS 官方样式美化文档中的所有表格。

    src / dst   路径；dst 为 None 时原地覆盖
    style       WPS 表格样式名（见 TABLE_STYLE_PRESETS）
    banded      是否启用行带（斑马纹）
    header_row  是否套用「标题行」特殊格式
    first_col   是否套用「第一列」特殊格式
    last_row    是否套用「最后一行」特殊格式
    autofit     是否按内容自动调整列宽
    """
    import win32com.client as w

    if dst is None:
        dst = src
    # 先在临时副本上操作，避免源文件被占用导致失败
    tmp = os.path.abspath('_wps_style_tmp.docx')
    shutil.copyfile(src, tmp)

    app, pid = _connect()
    app.Visible = False
    app.DisplayAlerts = 0
    doc = None
    try:
        doc = app.Documents.Open(tmp)
        n = doc.Tables.Count
        applied = 0
        for i in range(1, n + 1):
            t = doc.Tables(i)
            try:
                t.Style = style
            except Exception:
                # 样式名不匹配时回退到「网格型」
                t.Style = '网格型'
            # 条件格式（决定标题行/行带的视觉）
            try:
                t.ApplyStyleHeadingRows = bool(header_row)
                t.ApplyStyleLastRow = bool(last_row)
                t.ApplyStyleFirstColumn = bool(first_col)
                t.ApplyStyleLastColumn = False
                t.ApplyStyleRowBands = bool(banded)
                t.ApplyStyleColumnBands = False
            except Exception:
                pass
            if autofit:
                try:
                    t.Rows.Alignment = 1            # wdAlignRowCenter
                    t.PreferredWidthType = 2         # wdPreferredWidthPercent
                    t.PreferredWidth = 100
                except Exception:
                    pass
            applied += 1

        # 另存为 docx（格式 12 = wdFormatXMLDocument）
        doc.SaveAs2(os.path.abspath(dst), FileFormat=12)
        return {'tables': n, 'applied': applied, 'style': style, 'dst': dst}
    finally:
        if doc is not None:
            try: doc.Close(0)
            except Exception: pass
        try: app.Quit()
        except Exception: pass
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except Exception:
            pass


def apply_by_preset(src, dst=None, preset='grid_accent', **kw):
    """按预设键应用样式"""
    if preset not in TABLE_STYLE_PRESETS:
        raise KeyError(f'未知预设 {preset}，可选：{list(TABLE_STYLE_PRESETS)}')
    name = TABLE_STYLE_PRESETS[preset][0]
    return beautify_tables(src, dst, style=name, **kw)


if __name__ == '__main__':
    import argparse
    ap = argparse.ArgumentParser(description='用 WPS 官方表格样式美化 DOCX')
    ap.add_argument('src')
    ap.add_argument('-o', '--dst')
    ap.add_argument('-s', '--style', default='网格型 4')
    ap.add_argument('-p', '--preset', choices=list(TABLE_STYLE_PRESETS))
    ap.add_argument('--no-banded', action='store_true')
    ap.add_argument('--list', action='store_true', help='只列出所有可用样式')
    a = ap.parse_args()

    if a.list:
        names = list_table_styles(a.src if os.path.exists(a.src) else None)
        print(f'可用表格样式 {len(names)} 个：')
        for n in names:
            print('  ·', n)
        sys.exit(0)

    kw = {'banded': not a.no_banded}
    if a.preset:
        r = apply_by_preset(a.src, a.dst, a.preset, **kw)
    else:
        r = beautify_tables(a.src, a.dst, style=a.style, **kw)
    print(f"✅ 已美化 {r['applied']}/{r['tables']} 张表格（样式：{r['style']}）→ {r['dst']}")
