# -*- coding: utf-8 -*-
"""
OOXML 子元素顺序校验器

Word 对 pPr / rPr / tcPr / trPr / tblPr / sectPr 的**子元素顺序有强制 schema 要求**。
顺序违规时，LibreOffice 宽容地照渲染（看不出问题），
但 Word 可能丢弃整个 run 的属性甚至整段文字 —— 表现为"表格内容莫名缺失"。

本模块：
  1. 定义各容器的 schema 顺序表
  2. scan_ooxml_order(xml) → 列出所有顺序违规
  3. normalize_ooxml_order(xml) → 按 schema 顺序重排（修复）
"""
import re

# ── schema 顺序表（仅列 w: 命名空间相关容器）──────────────────────────
PPR_ORDER = [
    'pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr',
    'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs',
    'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct',
    'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd',
    'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents',
    'suppressOverlap', 'jc', 'textDirection', 'textAlignment',
    'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr',
    'pPrChange',
]

RPR_ORDER = [
    'rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike',
    'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof',
    'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern',
    'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd',
    'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout',
    'specVanish', 'oMath',
]

TCPR_ORDER = [
    'cnfStyle', 'tcW', 'gridSpan', 'hMerge', 'vMerge', 'tcBorders', 'shd',
    'noWrap', 'tcMar', 'textDirection', 'tcFitText', 'vAlign', 'hideMark',
]

TRPR_ORDER = [
    'cnfStyle', 'divId', 'gridBefore', 'gridAfter', 'wBefore', 'wAfter',
    'cantSplit', 'trHeight', 'tblHeader', 'tblCellSpacing', 'jc', 'hidden',
]

TBLPR_ORDER = [
    'tblStyle', 'tblpPr', 'tblOverlap', 'bidiVisual', 'tblStyleRowBandSize',
    'tblStyleColBandSize', 'tblW', 'jc', 'tblCellSpacing', 'tblInd',
    'tblBorders', 'shd', 'tblLayout', 'tblCellMar', 'tblLook', 'tblCaption',
    'tblDescription',
]

SECTPR_ORDER = [
    'headerReference', 'footerReference', 'footnotePr', 'endnotePr', 'type',
    'pgSz', 'pgMar', 'paperSrc', 'pgBorders', 'lnNumType', 'pgNumType',
    'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection',
    'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange',
]

CONTAINERS = {
    'w:pPr':   PPR_ORDER,
    'w:rPr':   RPR_ORDER,
    'w:tcPr':  TCPR_ORDER,
    'w:trPr':  TRPR_ORDER,
    'w:tblPr': TBLPR_ORDER,
    'w:sectPr': SECTPR_ORDER,
}


def _find_tag_end(inner, start):
    """从 '<' 处找到标签结束的 '>'（跳过引号内的 '>'）"""
    k = start
    in_q = False
    n = len(inner)
    while k < n:
        ch = inner[k]
        if ch == '"':
            in_q = not in_q
        elif ch == '>' and not in_q:
            return k
        k += 1
    return -1


def _child_tags(inner):
    """取容器内部的一级子元素标签名（只取 w: 命名空间，忽略 m:/o: 等）"""
    tags = []
    depth = 0
    i = 0
    n = len(inner)
    while i < n:
        j = inner.find('<', i)
        if j < 0:
            break
        if inner.startswith('</', j):
            k = _find_tag_end(inner, j)
            if k < 0:
                break
            depth -= 1
            i = k + 1
            if depth == 0:
                break
            continue
        k = _find_tag_end(inner, j)
        if k < 0:
            break
        tag_txt = inner[j + 1:k]
        selfclose = tag_txt.strip().endswith('/')
        name = tag_txt.strip().split()[0] if tag_txt.strip() else ''
        if depth == 0 and name.startswith('w:'):
            tags.append(name)
        if not selfclose:
            depth += 1
        i = k + 1
    return tags


def _pair_blocks(xml, cname):
    """找出所有 <cname ...> ... </cname> 配对块（含自闭合变体）。

    ⚠️ 正则 `<cname>(.*?)</cname>` 会把自闭合的 `<cname />` 当成开标签，
       导致匹配范围吞掉后面的兄弟节点。必须用深度扫描。
    """
    blocks = []
    i = 0
    n = len(xml)
    while i < n:
        m = re.compile(r'<%s(?:\s[^>]*)?>' % re.escape(cname)).search(xml, i)
        if not m:
            break
        tag = m.group(0)
        if tag.endswith('/>'):
            # 自闭合 → 不是配对块，跳过
            i = m.end()
            continue
        # 深度扫描找配对闭标签
        depth = 1
        p = m.end()
        while p < n and depth > 0:
            om = re.compile(r'<%s(?:\s[^>]*)?>|</%s>' % (re.escape(cname), re.escape(cname))).search(xml, p)
            if not om:
                break
            if om.group(0).startswith('</'):
                depth -= 1
            elif not om.group(0).endswith('/>'):
                depth += 1
            p = om.end()
        blocks.append((m.start(), p, m.group(0), xml[m.start():p]))
        i = p
    return blocks


def scan_ooxml_order(xml):
    """扫描并返回所有顺序违规 [{container, tags, pos}]"""
    issues = []
    for cname, order in CONTAINERS.items():
        for start, end, open_tag, block in _pair_blocks(xml, cname):
            inner = block[len(open_tag):block.rindex('</%s>' % cname)]
            tags = _child_tags(inner)
            known = [t for t in tags if t[2:] in order]
            if not known:
                continue
            idx = [order.index(t[2:]) for t in known]
            if idx != sorted(idx):
                issues.append({
                    'container': cname,
                    'tags': known,
                    'pos': start,
                })
    return issues


def _sort_children(inner, order):
    """把容器内部的一级 w: 子元素按 schema 顺序重排（非 w: 元素保持在原相对位置）"""
    items = []
    others = []
    i = 0
    n = len(inner)
    while i < n:
        j = inner.find('<', i)
        if j < 0:
            break
        if inner.startswith('</', j):
            k = inner.find('>', j)
            i = k + 1
            continue
        # 找标签结束位置（要跳过引号内的 '>'）
        k = j
        in_q = False
        while k < n:
            ch = inner[k]
            if ch == '"':
                in_q = not in_q
            elif ch == '>' and not in_q:
                break
            k += 1
        if k >= n:
            break
        tag_txt = inner[j + 1:k].strip()
        name = tag_txt.split()[0] if tag_txt else ''
        selfclose = tag_txt.endswith('/')
        if selfclose:
            frag = inner[j:k + 1]
            (items if name.startswith('w:') else others).append((name, frag))
            i = k + 1
            continue
        # 找配对闭标签（跳过属性值里的 '>'）
        # ⚠️ 自闭合标签（<w:rPr />）不参与深度计数，否则会吃掉父元素的闭标签
        depth = 1
        m = k + 1
        while m < n and depth > 0:
            o = inner.find('<', m)
            if o < 0:
                break
            p = _find_tag_end(inner, o)
            if p < 0:
                break
            t = inner[o + 1:p].strip()
            if t.startswith('/'):
                depth -= 1
            elif not t.endswith('/'):
                depth += 1
            m = p + 1
        frag = inner[j:m]
        (items if name.startswith('w:') else others).append((name, frag))
        i = m

    def key(it):
        nm = it[0][2:]
        return order.index(nm) if nm in order else 10_000

    items.sort(key=key)
    return ''.join(f for _, f in items) + ''.join(f for _, f in others)


def normalize_ooxml_order(xml):
    """把所有容器的子元素按 schema 顺序重排（从后往前替换，避免位移影响）"""
    for cname, order in CONTAINERS.items():
        blocks = _pair_blocks(xml, cname)
        if not blocks:
            continue
        out = []
        cursor = 0
        for start, end, open_tag, block in blocks:
            out.append(xml[cursor:start])
            inner = block[len(open_tag):block.rindex('</%s>' % cname)]
            new_inner = _sort_children(inner, order)
            out.append(open_tag + new_inner + '</%s>' % cname)
            cursor = end
        out.append(xml[cursor:])
        xml = ''.join(out)
    return xml
