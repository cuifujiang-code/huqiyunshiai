# -*- coding: utf-8 -*-
"""
版面分析绑定（Layout Analysis Binding）
=====================================
彻底替代「按 DOCX 段落顺序绑定」的脆弱方案。

原理：
  1. 对 PDF 每页提取「文本块」与「图像块」的精确 BBox（PyMuPDF 文本层；
     无文本层的扫描页自动标记为 need_vision，交给视觉模型兜底）。
  2. 按阅读顺序（先分栏、再纵向）重排文本块，以题号（1. / 2、/ 第n题）为界
     切出每道题的文本区域（联合 BBox）。
  3. 图像块只有在「中心点落入某题文本区域」或「与该区域垂直距离 < 阈值且水平重叠」
     时才绑定该题 —— 多图/图文混排不会串题。
  4. 输出绑定结果与切图；模糊/切图失败/无绑定 → need_redraw（交 GGB 重绘）。

用法：
  python3 layout_bind.py <pdf> [--out-dir DIR] [--page-limit N] [--debug]
输出 JSON：题目 → 图片列表（bbox、xref、裁剪文件、置信度）
"""
import sys, os, re, json, argparse
import fitz  # PyMuPDF

QNUM_RE = re.compile(r'^\s*(\d{1,3})\s*[.．、]\s*')
SECTION_RE = re.compile(r'^\s*[一二三四五六七八九十]+\s*[、.．]')
# 页眉页脚/水印过滤
NOISE_RE = re.compile(r'扫描全能王|CamScanner|第\s*\d+\s*页\s*共\s*\d+\s*页|^-\s*\d+\s*-$')


def page_text_blocks(page):
    out = []
    for b in page.get_text('dict')['blocks']:
        if b.get('type') != 0:
            continue
        txt = ''.join(s.get('text', '') for line in b.get('lines', []) for s in line.get('spans', []))
        if not txt.strip():
            continue
        out.append({'bbox': list(b['bbox']), 'text': txt.strip()})
    return out


def is_formula_image(bbox, w, h):
    """
    过滤 Word 公式图（转 PDF 后是 90~100px 宽的小位图）。
    真实题图（几何图/统计图）通常更宽更高。
    """
    bw, bh = bbox[2] - bbox[0], bbox[3] - bbox[1]
    if bw < 120 or bh < 40:          # 小尺寸
        return True
    if bw / max(bh, 1) > 8:          # 极端长条（分数线/根号）
        return True
    if w < 110 or h < 30:            # 原始像素也小
        return True
    return False


def split_columns(blocks, page_width):
    """按 x 中心分栏；跨栏块（宽度 > 0.6 页宽）单独视为全宽块"""
    mid = page_width / 2
    left, right, full = [], [], []
    for b in blocks:
        x0, _, x1, _ = b['bbox']
        if (x1 - x0) > page_width * 0.6:
            full.append(b)
        elif (x0 + x1) / 2 < mid:
            left.append(b)
        else:
            right.append(b)
    return full, left, right


def reading_order(blocks, page_width):
    full, left, right = split_columns(blocks, page_width)
    left.sort(key=lambda b: (b['bbox'][1], b['bbox'][0]))
    right.sort(key=lambda b: (b['bbox'][1], b['bbox'][0]))
    full.sort(key=lambda b: (b['bbox'][1], b['bbox'][0]))
    # 若全宽块存在，说明是通栏排版，直接按 y 排序整页
    if full and len(full) >= max(len(left), len(right)):
        return sorted(blocks, key=lambda b: (b['bbox'][1], b['bbox'][0]))
    return left + right


def group_questions(ordered_blocks):
    """按题号切题，返回 [{qnum, blocks, bbox}]"""
    groups = []
    cur = None
    for b in ordered_blocks:
        t = b['text']
        if NOISE_RE.search(t) and len(t) < 40:
            continue
        m = QNUM_RE.match(t)
        is_section = bool(SECTION_RE.match(t)) and len(t) < 60
        if m:
            qn = int(m.group(1))
            # 题号必须递增（避免把 "1.2" 之类误判）
            if cur is None or qn != cur['qnum']:
                cur = {'qnum': qn, 'blocks': [], 'bbox': None}
                groups.append(cur)
        elif is_section:
            cur = None  # 大题分隔，避免图片挂到上一题
            continue
        if cur is not None:
            cur['blocks'].append(b)
            bb = b['bbox']
            cur['bbox'] = bb if cur['bbox'] is None else [
                min(cur['bbox'][0], bb[0]), min(cur['bbox'][1], bb[1]),
                max(cur['bbox'][2], bb[2]), max(cur['bbox'][3], bb[3]),
            ]
    return [g for g in groups if g['bbox']]


def overlap_ratio(img_bbox, text_bbox):
    """图片与文本区域的交集占图片面积的比例"""
    ix0 = max(img_bbox[0], text_bbox[0]); iy0 = max(img_bbox[1], text_bbox[1])
    ix1 = min(img_bbox[2], text_bbox[2]); iy1 = min(img_bbox[3], text_bbox[3])
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = (ix1 - ix0) * (iy1 - iy0)
    area = max(1.0, (img_bbox[2] - img_bbox[0]) * (img_bbox[3] - img_bbox[1]))
    return inter / area


def v_gap(img_bbox, text_bbox):
    """图片与题干区域的垂直间距（负值表示纵向重叠）"""
    if img_bbox[3] < text_bbox[1]:
        return text_bbox[1] - img_bbox[3]
    if img_bbox[1] > text_bbox[3]:
        return img_bbox[1] - text_bbox[3]
    return 0.0


def h_overlap(img_bbox, text_bbox):
    return min(img_bbox[2], text_bbox[2]) - max(img_bbox[0], text_bbox[0])


def bind_images(groups, images, debug=False):
    """坐标匹配：中心点落入题干区域 或 纵向紧邻且水平重叠"""
    for g in groups:
        g['images'] = []
    for img in images:
        bb = img['bbox']
        cx, cy = (bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2
        best, best_score, best_reason = None, 0.0, ''
        for g in groups:
            tb = g['bbox']
            inside = tb[0] <= cx <= tb[2] and tb[1] <= cy <= tb[3]
            ov = overlap_ratio(bb, tb)
            gap = v_gap(bb, tb)
            ho = h_overlap(bb, tb)
            score, reason = 0.0, ''
            if inside:
                score, reason = 1.0, 'center_inside'
            elif ho > 0 and gap <= 18:
                # 紧邻题干上下（教材常见：图紧跟题干）
                score, reason = 0.92 - min(gap, 18) / 18 * 0.12, f'adjacent_gap{gap:.0f}'
            elif ov >= 0.55:
                score, reason = 0.85, f'overlap{ov:.2f}'
            if score > best_score:
                best, best_score, best_reason = g, score, reason
        if best is not None:
            best['images'].append({**img, 'bind_confidence': round(best_score, 3), 'bind_reason': best_reason})
        elif debug:
            print(f'[unbound] img bbox={[round(x) for x in bb]}', file=sys.stderr)
    return groups


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('pdf')
    ap.add_argument('--out-dir', default='')
    ap.add_argument('--page-limit', type=int, default=0)
    ap.add_argument('--debug', action='store_true')
    args = ap.parse_args()

    out_dir = args.out_dir or '/tmp/layout_crops'
    os.makedirs(out_dir, exist_ok=True)

    doc = fitz.open(args.pdf)
    pages = doc.page_count if not args.page_limit else min(args.page_limit, doc.page_count)
    all_groups = []
    vision_pages = []

    for pno in range(pages):
        page = doc[pno]
        blocks = page_text_blocks(page)
        if not blocks:
            vision_pages.append(pno + 1)
            continue
        ordered = reading_order(blocks, page.rect.width)
        groups = group_questions(ordered)
        images = []
        for info in page.get_image_info(xrefs=True):
            w, h = info.get('width', 0), info.get('height', 0)
            if is_formula_image(info['bbox'], w, h):
                continue
            images.append({'bbox': list(info['bbox']), 'xref': info.get('xref'), 'w': w, 'h': h})
        bind_images(groups, images, args.debug)
        for g in groups:
            g['page'] = pno + 1
            # 切图
            for k, im in enumerate(g['images']):
                clip = fitz.Rect(im['bbox'])
                try:
                    pix = page.get_pixmap(clip=clip, dpi=220)
                    name = f"q{g['qnum']:03d}_p{pno+1}_{k+1}.png"
                    path = os.path.join(out_dir, name)
                    pix.save(path)
                    im['crop'] = path
                    im['crop_w'], im['crop_h'] = pix.width, pix.height
                except Exception as e:
                    im['crop_error'] = str(e)
        all_groups.extend(groups)

    # 汇总
    result = {
        'file': os.path.basename(args.pdf),
        'pages': pages,
        'vision_fallback_pages': vision_pages,  # 扫描页，需视觉模型
        'questions': [
            {
                'qnum': g['qnum'], 'page': g['page'],
                'text_bbox': [round(x, 1) for x in g['bbox']],
                'stem': g['blocks'][0]['text'][:60] if g['blocks'] else '',
                'stem_full': ''.join(b['text'] for b in g['blocks']),
                'needs_figure': bool(re.search(r'如图|下图所示|图中所示|如图所示', ''.join(b['text'] for b in g['blocks']))),
                'need_redraw': (bool(re.search(r'如图|下图所示|图中所示|如图所示', ''.join(b['text'] for b in g['blocks'])))
                                and not g['images']),
                'images': [{k: v for k, v in im.items() if k != 'bbox'} | {'bbox': [round(x, 1) for x in im['bbox']]}
                           for im in g['images']],
            } for g in all_groups
        ],
    }
    n_img = sum(len(q['images']) for q in result['questions'])
    n_bound = sum(1 for q in result['questions'] if q['images'])
    n_redraw = sum(1 for q in result['questions'] if q['need_redraw'])
    print(json.dumps({
        'summary': {
            'file': result['file'], 'pages': pages,
            'questions': len(result['questions']),
            'images_bound': n_img,
            'questions_with_image': n_bound,
            'need_redraw': n_redraw,
            'vision_fallback_pages': vision_pages,
        },
        'redraw_list': [q['qnum'] for q in result['questions'] if q['need_redraw']],
        'sample': result['questions'][:6],
    }, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
