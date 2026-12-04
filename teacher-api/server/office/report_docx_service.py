# -*- coding: utf-8 -*-
r"""
报告导出服务（Markdown → DOCX）
════════════════════════════════════════════════════════════════════
把结构化报告 Markdown 转成**可交付的 Word 文档**：
  · 公式 → Word 原生 OMML（可双击编辑，不是图片）
  · 表格 → 官方「一键美化」样式（GridTable4-Accent1，蓝色表头 + 斑马纹）
  · 列宽按视觉宽度智能分配，总宽锁定版心（A4 = 9070 twips），不溢出
  · 行不跨页断开、表头跨页重复
  · OOXML 子元素顺序规范化 —— 顺序违规会让 **Word 丢弃文字**（LibreOffice 却正常显示）

启动：
    python3 report_docx_service.py --port 8803
接口：
    GET  /health              → {"ok": true, "pandoc": "..."}
    POST /export/docx         → {"markdown": "...", "filename": "报告.docx"}
                                → 返回 .docx 二进制（Content-Disposition attachment）

⚠️ 踩过的坑（别改）：
  1. 表格行内公式含 `|`（如 $|AB|$）会被 Pandoc 的 pipe_tables 当列分隔符 → 必须转义成
     `\lvert AB \rvert`（**必须留空格**，粘连成 `\lvertAB\rvert` 会让 Pandoc 解析失败、公式退回纯文本）
  2. `rPr`/`pPr` 等容器内子元素顺序必须符合 OOXML schema，否则 Word 丢内容
  3. 提取单元格文本不能用 `<w:t[^>]*>` —— 会误匹配 `<w:tcPr>`，把 XML 当文本算长度
  4. pandoc docx 默认西文字体，要显式设 eastAsia 字体，否则中文回退成宋体以外的样子
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from word_table_styles import apply_table_style          # noqa: E402
from ooxml_order import normalize_ooxml_order, scan_ooxml_order   # noqa: E402
import docx_layout                                        # noqa: E402

PANDOC = os.environ.get('PANDOC_BIN', 'pandoc')
STYLE = os.environ.get('REPORT_TABLE_STYLE', 'grid_accent')
LOOK = os.environ.get('REPORT_TABLE_LOOK', 'header_band')

# 版心宽：A4 纵向 11906 − 左右页边距 1418×2 = 9070 twips
PAGE_CONTENT_W = 9070
# 单个半角字符宽（9pt ≈ 105 twips，含字间距取 108）
CHAR_W = 108
# 斑马纹底色（表头底色交给官方样式统一处理）
ZEBRA = 'F5F8FC'


# ═══════════════════════════ Markdown 预处理 ═══════════════════════════

def escape_math_pipes(line):
    """把表格行内 $...$ 公式中的裸 | 转成成对的 \\lvert ... \\rvert。

    ⚠️ Pandoc 的 pipe_tables 会把表格行内任意 | 当列分隔符，
    公式里的 |AB|、|\\vec b| 会被切碎 → 单元格内容丢失。
    ⚠️ 只替换 | 本身，不动其它字符（空格必须保留，否则 \\lvertAB\\rvert 粘连
       会让 Pandoc 解析失败、公式退回纯文本）。
    """
    def repl(m):
        inner = m.group(1)
        out, idx = [], 0
        for ch in inner:
            if ch == '|':
                out.append(r'\lvert' if idx % 2 == 0 else r'\rvert')
                idx += 1
            else:
                out.append(ch)
        return '$' + ''.join(out) + '$'

    return re.sub(r'\$([^$]*)\$', repl, line)


def count_math_segments(md):
    """统计 markdown 中的公式段数（$$...$$ / $...$ / \\[…\\] / \\(…\\)）。

    与 document.xml 里的 <m:oMath 数量对比，即可识别 pandoc 是否把复杂公式
    静默降级成了普通文本 —— 这是「图片转 Word 输出乱码」的根因检测点。
    """
    if not md:
        return 0
    n = 0
    n += len(re.findall(r'\$\$[^$]+\$\$', md, re.S))
    # 去掉 $$ 段后统计单 $，避免重复计数
    rest = re.sub(r'\$\$[^$]+\$\$', '', md, flags=re.S)
    n += len(re.findall(r'\$[^$\n]+\$', rest))
    n += len(re.findall(r'\\\[.+?\\\]', md, re.S))
    n += len(re.findall(r'\\\(.+?\\\)', md, re.S))
    return n


# 历史 OCR 吞反斜杠的常见损坏：sinheta → \sin\theta、an^2heta → \tan^2\theta
_BROKEN_FUNC_THETA = re.compile(r'(?<![\\a-zA-Z])(sin|cos|tan|cot|log|ln)heta')
_BROKEN_TAN = re.compile(r'(?<![\\a-zA-Z])an(\^)')
_BROKEN_THETA = re.compile(r'(?<![\\a-zA-Z])heta')
_MATH_FUNC = re.compile(r'(?<![\\a-zA-Z])(sin|cos|tan|cot|sec|csc|log|ln|lim)(?![a-zA-Z])')


def repair_math_inner(inner):
    """只在 $...$ 内部修 OCR 丢包，避免误改正文。"""
    s = _BROKEN_FUNC_THETA.sub(r'\\\1\\theta', inner)
    s = _BROKEN_TAN.sub(r'\\tan\1', s)
    s = _BROKEN_THETA.sub(r'\\theta', s)
    s = _MATH_FUNC.sub(r'\\\1', s)
    return s


def normalize_math_delims(md):
    """修复 pandoc 不认的 `$ 公式 $`：开定界符后 / 闭定界符前有空格时，$ 会被当字面量输出。

    只处理成对的行内公式（最多 300 字符、不跨行），`$$...$$` 块公式原样保留。
    """
    out = []
    i = 0
    n = len(md)
    while i < n:
        a = md.find('$', i)
        if a < 0:
            out.append(md[i:])
            break
        # 转义的 \$ 不处理
        if a > 0 and md[a - 1] == '\\':
            out.append(md[i:a + 1])
            i = a + 1
            continue
        # 块公式 $$ ... $$
        if a + 1 < n and md[a + 1] == '$':
            b = md.find('$$', a + 2)
            if b < 0:
                out.append(md[i:])
                break
            out.append(md[i:b + 2])
            i = b + 2
            continue
        b = md.find('$', a + 1)
        if b < 0:
            out.append(md[i:])
            break
        inner = md[a + 1:b]
        if '\n' in inner or len(inner) > 300:
            out.append(md[i:a + 1])
            i = a + 1
            continue
        out.append(md[i:a + 1])
        out.append(repair_math_inner(inner.strip()))
        out.append('$')
        i = b + 1
    return ''.join(out)


def preprocess_markdown(md):
    """预处理：公式定界符纠正 + 表格行公式竖线转义 + 去掉首尾空行"""
    md = normalize_math_delims(md)
    out = []
    for ln in md.split('\n'):
        s = ln.strip()
        if s.startswith('|') and s.endswith('|'):
            ln = escape_math_pipes(ln)
        out.append(ln)
    text = '\n'.join(out)
    return re.sub(r'\n{3,}', '\n\n', text).strip()


# ═══════════════════════════ DOCX 后处理 ═══════════════════════════

def cell_text(tc):
    """提取单元格纯文本（**必须排除 <w:tcPr>/<w:tblPr>**）。"""
    parts = []
    for m in re.finditer(
            r'<w:t(?: [^>]*)?>(.*?)</w:t>|<m:t(?: [^>]*)?>(.*?)</m:t>', tc, re.S):
        parts.append(m.group(1) if m.group(1) is not None else (m.group(2) or ''))
    return ''.join(parts)


def split_cells(row):
    """正确切分 <w:tc>（不能把 <w:tcPr> 当成新单元格起点）"""
    cells, depth, start = [], 0, None
    for m in re.finditer(r'<w:tc>|</w:tc>', row):
        if m.group(0) == '<w:tc>':
            if depth == 0:
                start = m.start()
            depth += 1
        else:
            depth -= 1
            if depth == 0 and start is not None:
                cells.append(row[start:m.end()])
                start = None
    return cells


def visual_len(t):
    """视觉宽度：CJK/全角按 2 计，其余按 1 计"""
    n = 0
    for ch in t:
        n += 2 if (ord(ch) > 0x2E80 or ch in '，。；：、（）《》「」') else 1
    return n


def set_jc(body, align='center'):
    """在 pPr 中设置对齐（jc 必须排在 ind 之后）"""
    def fix(m):
        ppr = m.group(0)
        if '<w:jc ' in ppr:
            return ppr
        return ppr[:-len('</w:pPr>')] + f'<w:jc w:val="{align}"/></w:pPr>'
    return re.sub(r'<w:pPr>.*?</w:pPr>', fix, body, flags=re.S)


def beautify_tables(doc):
    """表格排版：智能列宽 + 行不跨页 + 表头跨页重复 + 短内容居中"""
    def fix_table(m):
        tbl = m.group(0)
        rows = re.findall(r'<w:tr\b.*?</w:tr>', tbl, re.S)
        if not rows:
            return tbl

        col_texts = [[cell_text(c) for c in split_cells(r)] for r in rows]
        ncol = max(len(v) for v in col_texts)

        col_head, col_data = [], []
        for ci in range(ncol):
            head = col_texts[0][ci] if ci < len(col_texts[0]) else ''
            col_head.append(visual_len(head))
            mx = 0
            for ri in range(1, len(col_texts)):
                if ci < len(col_texts[ri]):
                    segs = re.split(r'[\s，、；;（）()·/／]+', col_texts[ri][ci])
                    longest = max((visual_len(s) for s in segs), default=0)
                    mx = max(mx, min(longest, 16))
            col_data.append(mx)

        minw = []
        for i in range(ncol):
            need_chars = max(col_head[i], min(col_data[i], 9)) + 3
            minw.append(max(620, int(need_chars * CHAR_W)))
        want = [max(col_head[i], min(col_data[i], 14)) * CHAR_W + 200 for i in range(ncol)]
        want = [min(w, 2400) for w in want]

        total_w = PAGE_CONTENT_W
        sumw = sum(want)
        if sumw <= total_w:
            widths = [int(total_w * w / sumw) for w in want]
        else:
            base = sum(minw)
            if base >= total_w:
                widths = [max(420, int(total_w * m / base)) for m in minw]
            else:
                extra = [want[i] - minw[i] for i in range(ncol)]
                rest = total_w - base
                sum_extra = sum(extra) or 1
                widths = [minw[i] + int(rest * extra[i] / sum_extra) for i in range(ncol)]
        widths[-1] += total_w - sum(widths)
        if widths[-1] < 420:
            widths[-1] = 420

        # 总量充裕时才强制提升到最小宽度（否则 11 列宽表根本放不下）
        deficit = sum(minw[i] - widths[i] for i in range(ncol) if widths[i] < minw[i])
        if sum(widths) + deficit <= total_w:
            for i in range(ncol):
                if widths[i] < minw[i]:
                    widths[i] = minw[i]
        widest = widths.index(max(widths))
        over = sum(widths) - total_w
        if over > 0:
            widths[widest] = max(420, widths[widest] - over)
        else:
            widths[widest] = widths[widest] - over

        # 硬约束：总宽不得超版心，否则表格溢出页面
        assert sum(widths) <= total_w, f'列宽合计 {sum(widths)} 超出版心 {total_w}'

        tblpr = (
            f'<w:tblPr><w:tblStyle w:val="Table"/><w:tblW w:w="{total_w}" w:type="dxa"/>'
            '<w:tblLayout w:type="fixed"/>'
            '<w:tblLook w:firstRow="1" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" '
            'w:noHBand="0" w:noVBand="1" w:val="0020"/>'
            '</w:tblPr>'
        )
        grid = '<w:tblGrid>' + ''.join(f'<w:gridCol w:w="{w}"/>' for w in widths) + '</w:tblGrid>'

        new_rows = []
        for ri, r in enumerate(rows):
            out_cells = []
            ci = 0
            for c in split_cells(r):
                w = widths[ci] if ci < len(widths) else 800
                txt = cell_text(c)
                is_head = ri == 0
                body = c[c.index('>') + 1:c.rindex('</w:tc>')]
                body = re.sub(r'^<w:tcPr\s*/>', '', body)
                body = re.sub(r'^<w:tcPr>.*?</w:tcPr>', '', body, count=1, flags=re.S)
                tcpr = f'<w:tcPr><w:tcW w:w="{w}" w:type="dxa"/>'
                if not is_head and ri % 2 == 0:
                    tcpr += f'<w:shd w:val="clear" w:color="auto" w:fill="{ZEBRA}"/>'
                tcpr += '<w:vAlign w:val="center"/></w:tcPr>'
                if not txt.strip():
                    # 空单元格 → 填占位符，避免看起来像"漏了内容"
                    body = '<w:p><w:r><w:t>—</w:t></w:r></w:p>'
                elif len(txt) <= 8 and '<m:oMath' not in c:
                    body = set_jc(body, 'center')
                out_cells.append(f'<w:tc>{tcpr}{body}</w:tc>')
                ci += 1
            trpr = ('<w:trPr><w:cantSplit/><w:tblHeader w:val="on"/></w:trPr>' if ri == 0
                    else '<w:trPr><w:cantSplit/></w:trPr>')
            new_rows.append(f'<w:tr>{trpr}{"".join(out_cells)}</w:tr>')

        tbl = re.sub(r'<w:tblPr>.*?</w:tblPr>', tblpr, tbl, count=1, flags=re.S)
        tbl = re.sub(r'<w:tblGrid>.*?</w:tblGrid>', grid, tbl, count=1, flags=re.S)
        first = tbl.index('<w:tr')
        last_end = tbl.rindex('</w:tr>') + len('</w:tr>')
        return tbl[:first] + ''.join(new_rows) + tbl[last_end:]

    return re.sub(r'<w:tbl>.*?</w:tbl>', fix_table, doc, flags=re.S)


# 中文字体：pandoc 默认西文 Calibri，中文会走 fallback → 显式设定
DOC_DEFAULTS = (
    '<w:docDefaults>'
    '<w:rPrDefault><w:rPr>'
    '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" '
    'w:eastAsia="宋体" w:cs="Times New Roman"/>'
    '<w:sz w:val="21"/><w:szCs w:val="21"/>'
    '</w:rPr></w:rPrDefault>'
    '<w:pPrDefault><w:pPr>'
    '<w:spacing w:after="120" w:line="300" w:lineRule="auto"/>'
    '</w:pPr></w:pPrDefault>'
    '</w:docDefaults>'
)


def set_cjk_fonts(styles_xml):
    """把 docDefaults 换成中英混排友好配置（并保留原有其它设置）"""
    if '<w:docDefaults>' in styles_xml:
        styles_xml = re.sub(r'<w:docDefaults>.*?</w:docDefaults>',
                            DOC_DEFAULTS, styles_xml, count=1, flags=re.S)
    else:
        styles_xml = styles_xml.replace('<w:styles ', '<w:styles ', 1)
        styles_xml = re.sub(r'(<w:styles[^>]*>)', r'\1' + DOC_DEFAULTS, styles_xml, count=1)
    return styles_xml


def read_parts(path):
    z = zipfile.ZipFile(path)
    items = {n: z.read(n) for n in z.namelist()}
    z.close()
    return items


def write_parts(path, items):
    tmp = path + '.tmp'
    with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zo:
        for n, data in items.items():
            zo.writestr(n, data)
    os.replace(tmp, path)


EXAM_HEADER_TOKEN = '[[EXAM_HEADER]]'


def _exam_cell(label, width=2353):
    """考生信息表单单格（无边框 + 底横线）"""
    return ('<w:tc><w:tcPr>'
            f'<w:tcW w:w="{width}" w:type="dxa"/>'
            '<w:tcBorders><w:bottom w:val="single" w:sz="8" w:space="0" w:color="000000"/></w:tcBorders>'
            '<w:vAlign w:val="center"/></w:tcPr>'
            '<w:p><w:pPr><w:spacing w:before="80" w:after="80" w:line="240" w:lineRule="auto"/>'
            '<w:jc w:val="left"/></w:pPr>'
            '<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>'
            '<w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>'
            f'<w:t xml:space="preserve">{docx_layout.esc(label)}</w:t></w:r></w:p></w:tc>')


def exam_front_xml():
    """高考卷卷头：学校/姓名/班级/考号 四列均分填空表 + 密封线"""
    cells = ''.join(_exam_cell(t) for t in ('学校：', '姓名：', '班级：', '考号：'))
    table = ('<w:tbl><w:tblPr>'
             '<w:tblW w:w="5000" w:type="pct"/>'
             '<w:tblBorders>'
             '<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
             '<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
             '<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
             '<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
             '<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
             '<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
             '</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>'
             '<w:tblGrid><w:gridCol w:w="2353"/><w:gridCol w:w="2353"/>'
             '<w:gridCol w:w="2353"/><w:gridCol w:w="2353"/></w:tblGrid>'
             f'<w:tr>{cells}</w:tr></w:tbl>')
    seal = docx_layout.p_text(
        '—————— 密 封 线 内 不 要 答 题 ——————',
        size=18, color='595959', align='center', space_before=120, space_after=200,
        font_cn='宋体')
    return table + seal


def inject_exam_front(doc_xml):
    """把 [[EXAM_HEADER]] 独占段落替换为卷头表格 + 密封线"""
    if EXAM_HEADER_TOKEN not in doc_xml:
        return doc_xml
    pattern = re.compile(
        r'<w:p\b[^>]*>(?:(?!</w:p>).)*?' + re.escape(EXAM_HEADER_TOKEN) + r'(?:(?!</w:p>).)*?</w:p>',
        re.S)
    replaced, n = pattern.subn(exam_front_xml(), doc_xml, count=1)
    return replaced if n else doc_xml


def apply_exam_typography(styles_xml):
    """高考试卷正文字号收口：pandoc 的 Compact 样式默认 9pt，压成 12pt + 1.5 倍行距"""
    def fix(m):
        block = m.group(0)
        block = re.sub(r'<w:sz w:val="\d+"/>', '<w:sz w:val="24"/>', block)
        block = re.sub(r'<w:szCs w:val="\d+"/>', '<w:szCs w:val="24"/>', block)
        block = re.sub(
            r'<w:spacing[^/]*/>',
            '<w:spacing w:before="60" w:after="60" w:line="360" w:lineRule="auto"/>',
            block)
        return block
    out = re.sub(r'<w:style [^>]*w:styleId="Compact".*?</w:style>', fix, styles_xml, flags=re.S)
    # 正文字体兜底宋体（防止 pandoc 回退西文字体）
    out = re.sub(
        r'(<w:style [^>]*w:styleId="Normal".*?<w:rPr>)(.*?)(</w:rPr>)',
        lambda m: m.group(1) + m.group(2) + '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' + m.group(3),
        out, count=1, flags=re.S)
    return out


def plain_exam_tables(doc_xml):
    """选项表格一律无边框、无底纹、均分列宽（高考试卷 Grid 风格，不是蓝色主题表）"""
    borders_none = ('<w:tblBorders>'
                    '<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
                    '<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
                    '<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
                    '<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
                    '<w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
                    '<w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>'
                    '</w:tblBorders>')
    # 1) 去掉主题表格样式引用
    out = re.sub(r'<w:tblStyle w:val="[^"]*"/>', '', doc_xml)

    # 2) 每个表格补无边框定义
    def fix_tbl(m):
        tbl_pr = m.group(0)
        if '<w:tblBorders' not in tbl_pr:
            tbl_pr = tbl_pr.replace('<w:tblPr>', '<w:tblPr>' + borders_none, 1)
        return tbl_pr
    out = re.sub(r'<w:tblPr>.*?</w:tblPr>', fix_tbl, out, flags=re.S)

    # 3) 去掉单元格底纹（Accent1 表头色）
    def fix_tc(m):
        return re.sub(r'<w:shd[^>]*/>', '', m.group(0))
    out = re.sub(r'<w:tcPr>.*?</w:tcPr>', fix_tc, out, flags=re.S)
    return out


def markdown_to_docx(markdown, out_path, layout=None, reference_doc=None):
    """Markdown → DOCX（含公式、官方表格样式、列宽优化、版式、OOXML 规范化）

    layout = {
      'cover':  {...},        # 封面（标题/副标题/元信息/指标卡）
      'toc':    [{'title','sub'}],
      'header': {'left': '...', 'right': '...'},
      'footer': '...',
    }
    """
    layout = layout or {}
    md = preprocess_markdown(markdown)
    tmpdir = tempfile.mkdtemp(prefix='rpt_')
    try:
        md_path = os.path.join(tmpdir, 'report.md')
        raw_path = os.path.join(tmpdir, 'raw.docx')
        with open(md_path, 'w', encoding='utf-8') as f:
            f.write(md)

        # ① Pandoc：LaTeX → Word 原生 OMML
        cmd = [
            PANDOC, md_path, '-o', raw_path,
            '--from', 'markdown+tex_math_dollars+pipe_tables+raw_attribute',
            '--to', 'docx',
            '--standalone',
        ]
        # 高考试卷母版：继承页面设置 / 宋体正文 / 标题样式
        if reference_doc and os.path.exists(reference_doc):
            cmd.append(f'--reference-doc={reference_doc}')
        r = subprocess.run(cmd, capture_output=True, timeout=300)
        if r.returncode != 0 or not os.path.exists(raw_path):
            raise RuntimeError('pandoc 失败：' + r.stderr.decode('utf-8', 'replace')[:500])

        items = read_parts(raw_path)

        # ② 中文字体（docDefaults）
        if 'word/styles.xml' in items:
            s = items['word/styles.xml'].decode('utf-8')
            items['word/styles.xml'] = set_cjk_fonts(s).encode('utf-8')

        # ③ 表格排版（列宽 / 行不跨页 / 表头重复）+ 高考试卷卷头
        d = items['word/document.xml'].decode('utf-8')
        d = beautify_tables(d)
        d = inject_exam_front(d)

        # ④ 封面 + 目录（插到 body 最前）
        front = ''
        if layout.get('cover'):
            front += docx_layout.cover_xml(layout['cover'])
        if layout.get('toc'):
            front += docx_layout.toc_xml(layout['toc'])
        if front:
            m = re.search(r'(<w:body[^>]*>)', d)
            if m:
                d = d[:m.end()] + front + d[m.end():]
        items['word/document.xml'] = d.encode('utf-8')

        # ⑤ 页眉页脚 + 页面设置（含 sectPr 替换）
        items = docx_layout.attach_header_footer(
            items,
            (layout.get('header') or {}).get('left', ''),
            (layout.get('header') or {}).get('right', ''),
            layout.get('footer', ''),
        )
        write_parts(raw_path, items)

        # ⑥ 官方表格样式（等价「表格一键美化」）
        apply_table_style(raw_path, out_path, style=STYLE, look=LOOK)

        # ⑦ 段落样式（中文标题/正文）+ OOXML 顺序规范化（防 Word 丢内容）
        items = read_parts(out_path)
        if 'word/styles.xml' in items:
            s = items['word/styles.xml'].decode('utf-8')
            items['word/styles.xml'] = docx_layout.apply_paragraph_styles(s).encode('utf-8')
        for part in ('word/document.xml', 'word/styles.xml',
                     'word/header1.xml', 'word/header2.xml',
                     'word/footer1.xml', 'word/footer2.xml'):
            if part in items:
                s = items[part].decode('utf-8')
                items[part] = normalize_ooxml_order(s).encode('utf-8')

        # ★ 高考试卷版式收口：12pt 正文 + 无边框均分选项表
        if reference_doc and os.path.exists(reference_doc):
            if 'word/styles.xml' in items:
                s = items['word/styles.xml'].decode('utf-8')
                items['word/styles.xml'] = normalize_ooxml_order(
                    apply_exam_typography(s)).encode('utf-8')
            d = items['word/document.xml'].decode('utf-8')
            items['word/document.xml'] = normalize_ooxml_order(
                plain_exam_tables(d)).encode('utf-8')

        write_parts(out_path, items)

        # ⑧ 自检
        items = read_parts(out_path)
        d = items['word/document.xml'].decode('utf-8')
        remain = scan_ooxml_order(d)
        return {
            'path': out_path,
            'formulas': d.count('<m:oMath'),
            'formulaInputs': count_math_segments(md),
            'tables': d.count('<w:tbl>'),
            'bytes': os.path.getsize(out_path),
            'orderIssues': len(remain),
        }
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


# ═══════════════════════════ HTTP 服务 ═══════════════════════════

class Handler(BaseHTTPRequestHandler):
    server_version = 'ReportDocx/1.0'

    def log_message(self, fmt, *args):
        sys.stderr.write('[report-docx] ' + (fmt % args) + '\n')

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith('/health'):
            ver = ''
            try:
                ver = subprocess.run([PANDOC, '--version'], capture_output=True,
                                     timeout=15).stdout.decode('utf-8', 'replace').split('\n')[0]
            except Exception:
                pass
            self._json(200, {'ok': True, 'pandoc': ver, 'style': STYLE, 'look': LOOK})
            return
        self._json(404, {'ok': False, 'message': 'not found'})

    def do_POST(self):
        if not self.path.startswith('/export/docx'):
            self._json(404, {'ok': False, 'message': 'not found'})
            return
        try:
            n = int(self.headers.get('Content-Length', '0'))
            if n <= 0:
                self._json(400, {'ok': False, 'message': '空请求体'})
                return
            if n > 60 * 1024 * 1024:
                self._json(413, {'ok': False, 'message': '请求体过大'})
                return
            payload = json.loads(self.rfile.read(n).decode('utf-8'))
        except Exception as e:
            self._json(400, {'ok': False, 'message': f'请求体解析失败：{e}'})
            return

        md = payload.get('markdown') or ''
        filename = payload.get('filename') or '学习诊断报告.docx'
        layout = payload.get('layout') or {}
        reference_doc = payload.get('referenceDoc')
        if reference_doc in ('exam', 'exam_template'):
            reference_doc = os.environ.get(
                'EXAM_TEMPLATE_PATH', '/var/teacher-api/_templates/exam_template.docx')
        if not md.strip():
            self._json(400, {'ok': False, 'message': 'markdown 为空'})
            return

        tmpdir = tempfile.mkdtemp(prefix='rpt_out_')
        try:
            out = os.path.join(tmpdir, 'report.docx')
            stat = markdown_to_docx(md, out, layout=layout, reference_doc=reference_doc)
            with open(out, 'rb') as f:
                data = f.read()
            sys.stderr.write(f'[report-docx] 生成完成 {stat}\n')
            self.send_response(200)
            self.send_header('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
            self.send_header('Content-Length', str(len(data)))
            # 让调用方识别「pandoc 静默降级」：输入有 N 段公式但只输出 M 个 OMML 时，
            # 说明复杂公式被转成了普通文本。Node 侧据此切换为高保真原图交付。
            self.send_header('X-OMML-Math-Input', str(stat.get('formulaInputs', 0)))
            self.send_header('X-OMML-Math-Output', str(stat.get('formulas', 0)))
            self.send_header(
                'Content-Disposition',
                "attachment; filename=\"report.docx\"; filename*=UTF-8''" +
                _url_quote(filename))
            self.end_headers()
            self.wfile.write(data)
        except Exception as e:
            import traceback
            traceback.print_exc()
            self._json(500, {'ok': False, 'message': f'导出失败：{e}'})
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)


def _url_quote(s):
    from urllib.parse import quote
    return quote(s.encode('utf-8'))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=int(os.environ.get('REPORT_DOCX_PORT', 8803)))
    ap.add_argument('--host', default='127.0.0.1')
    a = ap.parse_args()
    srv = ThreadingHTTPServer((a.host, a.port), Handler)
    sys.stderr.write(f'[report-docx] 监听 {a.host}:{a.port}（pandoc={PANDOC}）\n')
    srv.serve_forever()


if __name__ == '__main__':
    main()
