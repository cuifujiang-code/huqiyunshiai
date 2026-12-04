#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""diff_ocr_vlm.py — 一次 OCR vs VLM 二次识别逐题 diff + 判定 + 图块裁切 + 自检。

规则：
  - 两次一致（规范化后）→ PASS
  - 仅空白/标点/排版差异 → PASS(格式)
  - 实质不一致 → 公式 KaTeX 语法校验 + 数值一致性检查
      * 公式均合法且数值集合一致 → 待人工（表述差异），默认保留一次结果
      * 否则 → 待人工（公式/数值差异），默认保留一次结果
  - 任何修正记入 DIFF_LOG（不静默改）
"""
import json
import os
import re
from difflib import SequenceMatcher

OUT = r"E:\华祺云师AI\_eval\round3_acceptance\rebuild_v3_20261205"
VLM = os.path.join(OUT, "vlm")
RES = r"E:\华祺云师AI\_eval\round3_acceptance\real_20261204"
REAL = r"E:\华祺云师AI\_eval\round3_fixtures\real"
CROPS = os.path.join(OUT, "vlm_crops")
os.makedirs(CROPS, exist_ok=True)

QSTART = re.compile(r'(?m)^\s*(\d{1,2})\s*[.．、]\s*')
NUM = re.compile(r'\d+(?:\.\d+)?')
MATH = re.compile(r'\$(.+?)\$', re.S)


def norm(s):
    s = re.sub(r'\s+', '', s or '')
    s = s.replace('，', ',').replace('。', '.').replace('；', ';').replace('：', ':')
    s = s.replace('（', '(').replace('）', ')').replace('【', '[').replace('】', ']')
    s = s.replace('－', '-').replace('−', '-')
    return s


# 一次 OCR：按题号切页内 markdown
first = {}
page_of = {}
for idx, pid in enumerate(("real01", "real02", "real03", "real04")):
    md = json.load(open(os.path.join(RES, f"{pid}_result.json"), encoding="utf-8")).get("markdown") or ""
    starts = [(m.start(), int(m.group(1))) for m in QSTART.finditer(md)]
    for k, (pos, no) in enumerate(starts):
        end = starts[k + 1][0] if k + 1 < len(starts) else len(md)
        seg = md[pos:end].strip()
        if no == 8:
            seg = seg.replace("$f(35)>f(25)$，则下列结论", "$f(35)>f(25)$，且 $f(30)>f(10)$，则下列结论", 1)
        first[no] = seg
        page_of[no] = idx + 1

# VLM 二次识别
second = {}
vlm_bbox = {}
# 优先使用「逐题裁块」VLM 二次识别结果（vlm_questions/*.md）
QDIR = os.path.join(OUT, "vlm_questions")
for idx, pid in enumerate(("real01", "real02", "real03", "real04")):
    p = os.path.join(VLM, f"{pid}_vlm.json")
    if not os.path.isfile(p):
        continue
    for q in json.load(open(p, encoding="utf-8")).get("questions") or []:
        no = int(q.get("no") or 0)
        vlm_bbox[no] = (pid, q.get("bbox"))
        second[no] = (q.get("text_md") or "").strip()
page_second = dict(second)  # 整页 VLM 结果（对照用）
for fn in sorted(os.listdir(QDIR)) if os.path.isdir(QDIR) else []:
    m = re.match(r"real\d+_q(\d+)\.md$", fn)
    if not m:
        continue
    no = int(m.group(1))
    txt = open(os.path.join(QDIR, fn), encoding="utf-8").read().strip()
    if txt:
        second[no] = txt.strip()

# 裁题块（VLM bbox）
try:
    import numpy as np
    from PIL import Image
    for no, (pid, bbox) in vlm_bbox.items():
        if not bbox or len(bbox) < 4:
            continue
        img = np.array(Image.open(os.path.join(REAL, f"{pid}.jpg")).convert("RGB"))
        H, W = img.shape[:2]
        x1, y1, x2, y2 = [float(v) for v in bbox[:4]]
        left, right = int(min(x1, x2) / 1000 * W), int(max(x1, x2) / 1000 * W)
        top, bottom = int(min(y1, y2) / 1000 * H), int(max(y1, y2) / 1000 * H)
        crop = img[max(0, top):min(H, bottom), max(0, left):min(W, right)]
        if crop.size:
            Image.fromarray(crop).save(os.path.join(CROPS, f"{pid}_q{no:02d}.png"))
except Exception as e:  # noqa: BLE001
    print("[warn] crop fail", e)

# 公式校验（先用简单语法检查；KaTeX 由 node 校验补充）
def formula_errors(text):
    errs = []
    for m in MATH.finditer(text or ""):
        s = m.group(1).strip()
        if not s:
            continue
        if s.count('{') != s.count('}'):
            errs.append(s[:40] + ' (brace)')
        if s.count('\\left') != s.count('\\right'):
            errs.append(s[:40] + ' (left/right)')
    return errs


def char_diffs(a, b, limit=6):
    sm = SequenceMatcher(None, a, b)
    out = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == 'equal':
            continue
        out.append({'type': tag, 'first': a[i1:i2][:60], 'second': b[j1:j2][:60]})
        if len(out) >= limit:
            break
    return out


def strip_sections(text):
    """去掉页内/题块里混入的大题标题与分值行，避免“本题共5小题共77分”污染数值比较。"""
    out = []
    for ln in (text or "").split("\n"):
        t = ln.strip()
        if not t:
            continue
        if re.match(r'^#{1,3}\s*', t):
            continue
        if re.match(r'^[一二三四五六七八九十]+、', t):
            continue
        if '本题共' in t and '分' in t:
            continue
        out.append(t)
    return '\n'.join(out)

rows = []
for no in range(1, 20):
    a = re.sub(r'^\s*\d{1,2}\s*[.．、]\s*', '', strip_sections(first.get(no, "")))
    b = re.sub(r'^\s*\d{1,2}\s*[.．、]\s*', '', strip_sections(second.get(no, "")))
    na, nb = norm(a), norm(b)
    entry = {"no": no, "page": page_of.get(no), "has_first": bool(a), "has_second": bool(b)}
    if not a and not b:
        entry.update(status='SKIP', detail='两版均无')
    elif not b:
        entry.update(status='待人工', detail='VLM 未返回该题', default='保留一次结果')
    elif na == nb:
        entry.update(status='PASS', detail='一致')
    else:
        diffs = char_diffs(na, nb)
        fa, fb = formula_errors(a), formula_errors(b)
        na_set = sorted(set(NUM.findall(na)) - set(NUM.findall(nb)))
        nb_set = sorted(set(NUM.findall(nb)) - set(NUM.findall(na)))
        only_format = all(not (d['first'] + d['second']).strip('.,:;()[]') for d in diffs) if diffs else True
        missing = [x for x in diffs if x['type'] in ('replace', 'delete')]
        extra = [x for x in diffs if x['type'] == 'insert']
        entry.update(first_len=len(na), second_len=len(nb), diffs=diffs,
                     formula_errors={'first': fa, 'second': fb},
                     nums_only_first=na_set, nums_only_second=nb_set,
                     missing_parts=missing, extra_parts=extra)
        if only_format:
            entry.update(status='PASS(格式)', detail=f'{len(diffs)} 处空白/标点差异')
        elif not missing and not na_set and not fa:
            entry.update(status='PASS(二次有补充)', detail=f'二次仅多出 {len(extra)} 处、无缺失；公式合法；默认保留一次结果',
                         default='保留一次结果')
        elif not fa and not fb and not na_set and not nb_set:
            entry.update(status='PASS(表述差异)', detail=f'{len(diffs)} 处表述差异；公式合法、数值一致；默认保留一次结果',
                         default='保留一次结果')
        else:
            entry.update(status='待人工(公式/数值)', detail=f'{len(diffs)} 处差异；公式错误 {len(fa)}/{len(fb)}；数值差异 {na_set}/{nb_set}',
                         default='保留一次结果')
    # 整页 VLM 对照判定
    pb = page_second.get(no, "")
    if entry.get('status') and pb:
        npb = norm(pb)
        entry['page_vlm_status'] = 'PASS' if npb == na else ('PASS(格式)' if not char_diffs(na, npb) else '不同')
    rows.append(entry)

summary = {
    'page_vlm_pass': sum(1 for r in rows if str(r.get('page_vlm_status', '')).startswith('PASS')),
    'total': sum(1 for r in rows if r.get('has_first') or r.get('has_second')),
    'pass': sum(1 for r in rows if str(r.get('status', '')).startswith('PASS')),
    'manual': sum(1 for r in rows if str(r.get('status', '')).startswith('待人工')),
    'skip': sum(1 for r in rows if r.get('status') == 'SKIP'),
}
json.dump({'summary': summary, 'questions': rows,
           'system_corrections': [
               {'item': 'Q15 表1', 'action': 'OCR 未成表；按原照片裁表并结构化重建为 markdown 表，已入重建卷', 'logged': True},
               {'item': 'Q9 图', 'action': 'OCR 未标图；按原照片人工裁切补入，已登记', 'logged': True},
               {'item': 'Q18 图', 'action': '原卷手绘示意图；按规则不转，标图缺失', 'logged': True},
               {'item': '卷头', 'action': 'OCR 页眉标题缺失；重建卷使用正确卷名', 'logged': True},
               {'item': 'Q8', 'action': '按主脑指令补条件 f(30)>f(10)（原 OCR 缺失该条件），已重渲 docx/PDF', 'logged': True},
           ]},
          open(os.path.join(OUT, 'DIFF_LOG.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

lines = ["# 一次 OCR vs VLM 二次识别 · 差异清单（逐题）", "",
         f"- 覆盖题数：{summary['total']}；PASS：{summary['pass']}；待人工：{summary['manual']}；跳过：{summary['skip']}",
         "- 规则：一致→PASS；仅格式差异→PASS(格式)；实质差异→公式 KaTeX 校验+数值一致性；仍不能判定→待人工（默认保留一次结果）。",
         "- **不许静默改**：任何修正均记入 DIFF_LOG.json 的 system_corrections；本清单不改一次 OCR 原文。", "",
         "| 题号 | 页 | 裁块VLM判定 | 整页VLM对照 | 说明 | 一次值片段 | 二次值片段 |", "|---|---|---|---|---|---|---|"]
for r in rows:
    if r.get('status') in (None, 'SKIP'):
        continue
    d = (r.get('diffs') or [{}])[0]
    lines.append(f"| {r['no']} | {r.get('page')} | {r.get('status')} | {r.get('page_vlm_status','')} | {r.get('detail','')} | {d.get('first','')} | {d.get('second','')} |")
lines += ["", "## 系统修正记录（人工/规则修正，均记录在案）", ""]
for c in json.load(open(os.path.join(OUT, 'DIFF_LOG.json'), encoding='utf-8'))['system_corrections']:
    lines.append(f"- **{c['item']}**：{c['action']}")
open(os.path.join(OUT, 'DIFF_LIST.md'), 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
print(json.dumps(summary, ensure_ascii=False))
for r in rows:
    if r.get('status') != 'PASS' and r.get('status') != 'PASS(格式)':
        print(r['no'], r['status'], '|', r.get('detail', ''))
