# -*- coding: utf-8 -*-
"""measure_layout.py —— 用 PyMuPDF 文本坐标（char/span/line bbox）测量试卷版式（只读 PDF）。

遵守验收规则 R1：只用文本坐标与渲染图，不用 PDF 文本顺序判断版式。

测量项：
  - 页面尺寸、正文左/上边界（相对 19mm 边距）
  - h2 大题标题 line 坐标（并区分「真 h2＝12.5pt」与「被当正文段落＝12.0pt」）
  - 题号 span 的首个非空白字符 / 题干首字符 / 回行 line 的 x 坐标
  - figure 图片矩形、figcaption line、fig-footnote line 及字形间距
  - 密封线竖排字符（左上 80pt 区块内逐字）与横排填空
用法：python measure_layout.py out.json pdf1 pdf2 ...
"""
import json
import re
import sys

import fitz

from measure_common import build_page, first_nonspace_char, line_of_span

LEFT_MARGIN_PT = 19.0 * 72 / 25.4    # generateExamPdf 实际边距 19mm = 53.86pt
REF_LEFT_MARGIN_PT = 19.05 * 72 / 25.4  # reference-paper.docx 19.05mm = 54.0pt
TOP_MARGIN_PT = 16.05 * 72 / 25.4
BOTTOM_MARGIN_PT = 25.4 * 72 / 25.4
QNO_RE = re.compile(r'^\d{1,3}\.$')
CJK_RE = re.compile(r'^[\u4e00-\u9fff]')
H2_RE = re.compile(r'^([一二三四五六七八九十]+、|(?:选择题|单选题|多选题|填空题|解答题|计算题|证明题|综合题|应用题|简答题|判断题)\s*[（(：:])')


def pt(v):
    return round(float(v), 2)


def measure(pdf):
    doc = fitz.open(pdf)
    page = doc[0]
    W, H = page.rect.width, page.rect.height
    lines, spans = build_page(page)
    footer_y = H - BOTTOM_MARGIN_PT

    images = []
    for img in page.get_images(full=True):
        try:
            for r in page.get_image_rects(img[0]):
                images.append({'xref': img[0], 'x0': pt(r.x0), 'y0': pt(r.y0), 'x1': pt(r.x1), 'y1': pt(r.y1),
                               'w': pt(r.width), 'h': pt(r.height)})
        except Exception:
            pass

    body_lines = [l for l in lines if TOP_MARGIN_PT + 80 < l['bbox'][1] < footer_y - 2]
    body_left = min((l['bbox'][0] for l in body_lines), default=None)
    body_top = min((l['bbox'][1] for l in body_lines), default=None)

    # 大题标题：line 级文本识别，区分 h2(12.5pt) 与段落形态(12.0pt)
    h2 = []
    for l in lines:
        if H2_RE.match(l['text'].strip()) and l['size'] >= 11.9:
            h2.append({'text': l['text'].strip()[:28], 'x0': pt(l['bbox'][0]), 'y0': pt(l['bbox'][1]),
                       'size': round(l['size'], 2), 'form': 'h2' if l['size'] >= 12.3 else 'para'})

    qrows = []
    for q in [s for s in spans if QNO_RE.match(s['text'].strip())]:
        line = line_of_span(q, lines)
        q_char, q_bbox = first_nonspace_char(q)
        stem_text, stem_x = None, None
        if line:
            # 同行、位于题号之后的 span：取其中第一个非空白字符的 x（跳过 Chrome 为间距生成的空格）
            cands = sorted([s for s in line['spans'] if s['bbox'][0] >= q['bbox'][2] - 0.5], key=lambda s: s['bbox'][0])
            for cand in cands:
                ch, cbox = first_nonspace_char(cand)
                if ch is not None:
                    stem_text, stem_x = ch, cbox[0]
                    break
        if stem_text is None:
            # v1 形态：题号绝对定位成独立 PDF line，题干在「同一 y、x 更大」的其它 span
            cands = sorted([s for s in spans if abs(s['bbox'][1] - q['bbox'][1]) < 1.2 and s['bbox'][0] > q['bbox'][2] - 0.5],
                           key=lambda s: s['bbox'][0])
            for cand in cands:
                ch, cbox = first_nonspace_char(cand)
                if ch is not None:
                    stem_text, stem_x = ch, cbox[0]
                    break
        wrapped = None
        if line:
            qy = line['bbox'][1]
            cand = [l for l in lines if qy + 10 < l['bbox'][1] < qy + 34 and 11.4 < l['size'] < 13.2
                    and CJK_RE.match(l['text'].strip()) and '题图' not in l['text']]
            if cand:
                wrapped = min(cand, key=lambda l: l['bbox'][1])
        qrows.append({
            'qno': q['text'].strip(), 'qno_x0': pt(q_bbox[0]) if q_bbox else pt(q['bbox'][0]), 'qno_y0': pt(q['bbox'][1]),
            'stem_first': stem_text,
            'stem_x0': pt(stem_x),
            'stem_dx_from_qno_x0': round(stem_x - q_bbox[0], 2) if stem_x is not None and q_bbox else None,
            'wrapped_text': wrapped['text'][:16] if wrapped else None,
            'wrapped_x0': pt(wrapped['bbox'][0]) if wrapped else None,
        })

    # 图注 / 脚注：line 级文本识别（兼容逐字符 span 的线上 PDF）
    caption = [l for l in lines if '题图' in l['text']]
    footnote = [l for l in lines if ('标准重绘' in l['text']) or ('系统重绘' in l['text'])]
    fig = images[0] if images else None
    cap0 = caption[0] if caption else None
    foot0 = footnote[0] if footnote else None
    # 图注/脚注用「首个非空白字符」的 bbox 上沿，避免 line bbox 的 ascent 误差
    cap_char = first_nonspace_char(cap0['spans'][0]) if cap0 else (None, None)
    foot_char = first_nonspace_char(foot0['spans'][0]) if foot0 else (None, None)
    gap = lambda a, b: round(b - a, 2) if (a is not None and b is not None) else None

    # 密封线竖排字符：一行一个 CJK 字、窄而高、位于左上 80pt 区块内
    seal_chars = []
    for s in spans:
        w = s['bbox'][2] - s['bbox'][0]
        h = s['bbox'][3] - s['bbox'][1]
        ch, cbox = first_nonspace_char(s)
        if ch is None:
            continue
        if s['bbox'][1] < TOP_MARGIN_PT + 82 and s['bbox'][0] < 75 and 4 <= w <= 11 and 6 <= h <= 13:
            seal_chars.append({'text': ch, 'x0': pt(cbox[0]), 'y0': pt(cbox[1]), 'x1': pt(cbox[2]), 'y1': pt(cbox[3])})
    blanks = [s for s in spans if ('姓名：' in s['text'] and '班级' in s['text'])]

    res = {
        'pdf': pdf,
        'page': {'w': pt(W), 'h': pt(H), 'mm': [round(W / 72 * 25.4, 2), round(H / 72 * 25.4, 2)]},
        'margins_expected_pt': {'left_19mm': pt(LEFT_MARGIN_PT), 'left_ref_docx_19.05mm': pt(REF_LEFT_MARGIN_PT),
                                'top': pt(TOP_MARGIN_PT), 'bottom': pt(BOTTOM_MARGIN_PT)},
        'body_left': pt(body_left) if body_left is not None else None,
        'body_left_delta_vs_19mm': round(body_left - LEFT_MARGIN_PT, 2) if body_left is not None else None,
        'body_top': pt(body_top) if body_top is not None else None,
        'h2': h2,
        'h2_vs_qno_dx': round(h2[0]['x0'] - qrows[0]['qno_x0'], 2) if (h2 and qrows) else None,
        'question_rows': qrows,
        'figure': fig,
        'figcaption': [{'text': l['text'].strip()[:24], 'x0': pt(l['bbox'][0]), 'y0': pt(l['bbox'][1]),
                        'char_y0': pt(cap_char[1][1]) if cap_char[1] else None,
                        'x1': pt(l['bbox'][2]), 'y1': pt(l['bbox'][3])} for l in caption],
        'footnote': [{'text': l['text'].strip()[:42], 'x0': pt(l['bbox'][0]), 'y0': pt(l['bbox'][1]),
                      'char_y0': pt(foot_char[1][1]) if foot_char[1] else None,
                      'x1': pt(l['bbox'][2]), 'y1': pt(l['bbox'][3])} for l in footnote],
        'seal': {
            'vertical_spans': seal_chars[:30],
            'vertical_count': len(seal_chars),
            'blanks_text': blanks[0]['text'][:60] if blanks else None,
        },
        'gaps': {
            'img_bottom_to_caption_char_top': gap(fig['y1'], cap_char[1][1]) if (fig and cap_char[1]) else None,
            'img_bottom_to_footnote_char_top': gap(fig['y1'], foot_char[1][1]) if (fig and foot_char[1]) else None,
            'caption_char_bottom_to_footnote_char_top': gap(cap_char[1][3], foot_char[1][1]) if (cap_char[1] and foot_char[1]) else None,
        },
        'footer_text': [l['text'][:40] for l in lines if l['bbox'][1] > footer_y - 2],
        'text_span_count': len(spans),
    }
    doc.close()
    return res


if __name__ == '__main__':
    import os
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    out_path = sys.argv[1]
    pdfs = sys.argv[2:]
    data = [measure(p) for p in pdfs]
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print(f'wrote {out_path} ({len(data)} pdfs)')
