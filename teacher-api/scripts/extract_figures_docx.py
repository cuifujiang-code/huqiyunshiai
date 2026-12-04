# -*- coding: utf-8 -*-
"""
1:1 原图精准提取管线（DOCX 原生图）
====================================
设计原则：只相信源文件。不重绘、不猜、不裁切。

流程：
  1. 解压 DOCX，直接取 word/media/ 里的**原始图片文件**（像素级 1:1，零损失）
  2. 解析 word/document.xml 的段落流，识别「题号段落」与「内嵌图片」
  3. 图片绑定到「它所在段落所属的题号区间」——即前后最近的题号锚点
  4. 过滤 Word 公式图（wmf/emf 小矢量）与装饰性图标
  5. 输出：每题的原始图片文件 + 尺寸 + 段落位置，供入库

严格题号识别（避免"注意事项 4．"这类误判）：
  - 必须形如 1. / 1、/ 1． 开头
  - 题号必须比上一个大 0~3（递增约束）
  - 排除含「考试结束/注意事项/答题卡/试卷共/满分」的段落

用法：
  python3 extract_figures_docx.py <docx> [--out DIR] [--json]
"""
import sys, os, re, json, zipfile, argparse
import xml.etree.ElementTree as ET

W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
VML = '{urn:schemas-microsoft-com:vml}'

QNUM_RE = re.compile(r'^\s*(\d{1,3})\s*[.．、]\s*')
SECTION_RE = re.compile(r'^\s*[一二三四五六七八九十]+\s*[、.．]')
NOISE_RE = re.compile(r'考试结束|注意事项|答题卡|试卷共|满分|考试用时|姓名|准考证|2B\s*铅笔|涂黑')

IMG_EXT_OK = {'.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp'}
IMG_EXT_SKIP = {'.wmf', '.emf', '.svg', '.tiff', '.tif'}

# 公式位图过滤：Word 公式转 PNG 后普遍是 90~110px 宽、20~40px 高
MIN_W, MIN_H = 150, 80
# 单题图片数上限：超过说明题号识别失败（图片被错误地全部归到同一题）
MAX_PER_QUESTION = 6


def image_size(z, path):
    try:
        from PIL import Image
        import io
        with z.open(path) as f:
            return Image.open(io.BytesIO(f.read())).size
    except Exception:
        return (0, 0)


def is_real_figure(z, path):
    """
    图像质量门禁：只放行「数学几何图 / 函数图像 / 统计图 / 原题实景照片」。
    排除：
      - 选项文字条（极扁，宽高比 > 5）
      - Logo / 水印（小块高饱和彩色 + 大片白底）
      - 广告横幅（大面积彩色 + 极扁）
      - 纯黑/纯白块（公式转换失败产物）
      - 过小图标

    Logo 判别核心：彩色像素占比落在 (1.5%, 35%) 且集中在角落 → 典型的
    「学科网小黄人 / 扫描全能王绿标 / 培优练图标」；真实照片彩色占比通常 >35%。
    """
    try:
        from PIL import Image, ImageStat
        import io
        with z.open(path) as f:
            img = Image.open(io.BytesIO(f.read())).convert('RGB')
    except Exception:
        return (False, 'unreadable', (0, 0))
    w, h = img.size
    if w < MIN_W or h < MIN_H:
        return (False, 'too_small', (w, h))
    ar = w / max(h, 1)
    if ar > 5 or ar < 0.22:
        return (False, 'extreme_aspect', (w, h))

    # 缩小后统计，快且足够准
    small = img.resize((min(w, 200), max(1, int(h * min(w, 200) / max(w, 1)))), Image.BILINEAR)
    hsv = small.convert('HSV')
    total = small.width * small.height
    colored = 0
    white = 0
    px = list(small.getdata())
    hsv_px = list(hsv.getdata())
    for i in range(total):
        r, g, b = px[i]
        s, v = hsv_px[i][1], hsv_px[i][2]
        if s > 90 and v > 60:
            colored += 1
        if r > 245 and g > 245 and b > 245:
            white += 1
    color_ratio = colored / max(total, 1)
    white_ratio = white / max(total, 1)

    # Logo / 水印：少量彩色 + 大片白底
    if 0.012 <= color_ratio < 0.35 and white_ratio > 0.55:
        return (False, 'logo_watermark', (w, h))
    # 大面积彩色 + 极扁 → 广告横幅
    if color_ratio >= 0.35 and ar > 4:
        return (False, 'ad_banner', (w, h))

    gray = small.convert('L')
    st = ImageStat.Stat(gray)
    lum, std = st.mean[0], st.stddev[0]
    if lum < 25 and std < 12:
        return (False, 'all_black', (w, h))
    if lum > 252 and std < 5:
        return (False, 'all_white', (w, h))
    return (True, 'ok', (w, h))




def read_rels(z):
    rels = {}
    try:
        xml = z.read('word/_rels/document.xml.rels').decode('utf-8', 'ignore')
    except KeyError:
        return rels
    for m in re.finditer(r'<Relationship[^>]*Id="([^"]*)"[^>]*Target="([^"]*)"', xml):
        rid, target = m.group(1), m.group(2)
        if target.startswith('media/'):
            target = 'word/' + target
        rels[rid] = target
    return rels


def para_text(p):
    return ''.join(t.text or '' for t in p.iter(W + 't'))


def para_images(p, rels):
    out = []
    for blip in p.iter(A + 'blip'):
        rid = blip.get(R + 'embed') or blip.get(R + 'link')
        if rid and rid in rels:
            out.append(rels[rid])
    for im in p.iter(VML + 'imagedata'):
        rid = im.get(R + 'id')
        if rid and rid in rels:
            out.append(rels[rid])
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('docx')
    ap.add_argument('--out', default='/tmp/docx_figs')
    ap.add_argument('--json', action='store_true')
    ap.add_argument('--debug', action='store_true')
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    z = zipfile.ZipFile(args.docx)
    rels = read_rels(z)
    root = ET.fromstring(z.read('word/document.xml'))
    body = root.find(W + 'body')
    paras = list(body.iter(W + 'p'))

    # 只取位图（原始文件），公式矢量（wmf/emf）跳过
    media_index = {}
    for name in z.namelist():
        if not name.startswith('word/media/'):
            continue
        ext = os.path.splitext(name)[1].lower()
        if ext in IMG_EXT_OK:
            media_index[name] = z.getinfo(name).file_size

    questions = []       # [{qnum, text, images:[media path]}]
    cur = None
    last_q = 0
    skipped_noise = 0

    for idx, p in enumerate(paras):
        txt = para_text(p).strip()
        imgs = para_images(p, rels)

        if txt:
            if NOISE_RE.search(txt):
                skipped_noise += 1
                # 噪声段落不切题，但其图片不归属任何题
                continue
            m = QNUM_RE.match(txt)
            if m:
                qn = int(m.group(1))
                # 递增约束：允许重复（同题多段）或 +1..+3
                if qn == last_q or (last_q < qn <= last_q + 3) or (last_q == 0 and qn <= 30):
                    cur = {'qnum': qn, 'text': txt[:120], 'stem_full': txt, 'images': [], 'paras': [idx]}
                    questions.append(cur)
                    last_q = qn
            elif SECTION_RE.match(txt):
                cur = None

        if cur is not None:
            for path in imgs:
                if path in media_index:
                    cur['images'].append({'media': path, 'bytes': media_index[path]})
            if txt:
                # 累积完整题干（用于指纹回填）
                cur['stem_full'] = (cur.get('stem_full', '') + ' ' + txt)[:1200]
                if len(cur['paras']) < 400:
                    cur['paras'].append(idx)

    # 导出原始图片（1:1 拷贝字节，零重编码）
    total = 0
    dropped_q = []
    dropped_reasons = {}
    FIG_REF_RE = re.compile(r'如图|下图|图中|所示|图形|图象|图像')
    for q in questions:
        # 闸门 1：题干不引用图形 → 该题所有图片都是选项/公式/装饰，全部丢弃
        if not FIG_REF_RE.search(q['text']):
            dropped_reasons['no_figure_ref'] = dropped_reasons.get('no_figure_ref', 0) + len(q['images'])
            q['images'] = []
            continue
        # 闸门 2：单题图数异常 → 题号识别失败，整题图片丢弃，绝不错配入库
        if len(q['images']) > MAX_PER_QUESTION:
            dropped_q.append({'qnum': q['qnum'], 'imgs': len(q['images']), 'reason': 'too_many_images'})
            q['images'] = []
            continue
        kept = []
        for k, im in enumerate(q['images']):
            src = im['media']
            ok, reason, (w, h) = is_real_figure(z, src)
            if not ok:
                dropped_reasons[reason] = dropped_reasons.get(reason, 0) + 1
                continue
            ext = os.path.splitext(src)[1].lower()
            name = f"q{q['qnum']:03d}_{k+1}{ext}"
            dst = os.path.join(args.out, name)
            with z.open(src) as f, open(dst, 'wb') as o:
                o.write(f.read())
            im.update({'saved': dst, 'name': name, 'w': w, 'h': h})
            kept.append(im)
            total += 1
        q['images'] = kept

    result = {
        'file': os.path.basename(args.docx),
        'paragraphs': len(paras),
        'media_bitmaps': len(media_index),
        'skipped_docx_vectors': len([n for n in z.namelist() if n.startswith('word/media/')
                                     and os.path.splitext(n)[1].lower() in IMG_EXT_SKIP]),
        'skipped_noise_paras': skipped_noise,
        'questions': len(questions),
        'images_extracted': total,
        'dropped_questions': dropped_q,
        'dropped_image_reasons': dropped_reasons,
        'with_image': [{'qnum': q['qnum'], 'count': len(q['images']),
                        'files': [i['name'] for i in q['images']],
                        'size': [f"{i['w']}x{i['h']}" for i in q['images']],
                        'stem': q['text'][:50],
                        'stem_full': q.get('stem_full', '')[:400],
                        'saved': [i['saved'] for i in q['images']]} for q in questions if q['images']],
    }
    if args.debug:
        result['all_questions'] = [{'qnum': q['qnum'], 'imgs': len(q['images']), 'stem': q['text'][:40]} for q in questions]
    print(json.dumps(result, ensure_ascii=False, indent=1))


if __name__ == '__main__':
    main()
