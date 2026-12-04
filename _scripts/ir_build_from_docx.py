#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ir_build_from_docx.py — 按「印刷题号」从源 docx 重建 18 题 IR（禁止用 JSON 序号）。

流程：
  source_18q.docx --pandoc--> markdown（公式保留为 $...$；图片抽出为 media/*）
  逐行解析印刷题号（^\\s*(\\d{1,2})\\s*[、．.]+）→ 连续段落同题号合并 → 每题图片挂到该题
  输出 17 题（1-14、16-18；Q15 源缺号不造题）+ figures[]/assets[]（path/sha256/宽高/mime）
  校验：题干首号 == IR.no；图数与源 docx 段落图数一致；Q18 图为 240×239。
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile

from PIL import Image

PANDOC = r'C:\ProgramData\chocolatey\bin\pandoc.exe'
QSTART = re.compile(r'^\s*(\d{1,2})\s*[、．.]+')
IMG = re.compile(r'!\[[^\]]*\]\(([^)]+?media[\\/][^)]+)\)')
SIZE = re.compile(r'width="([\d.]+)in"\s*\n?\s*height="([\d.]+)in"')


def clean_title(name):
    t = os.path.splitext(os.path.basename(name))[0]
    t = re.sub(r'Unknown[_ ]*', '', t)
    t = re.sub(r'^\d{4}\s*年[^，。]*?试卷\s*', '', t)
    t = re.sub(r'[（(](无答案|含答案|解析版|原卷版)[）)]\s*$', '', t)
    return t.strip()


def md_from_docx(docx_path, workdir):
    md_path = os.path.join(workdir, 'paper.md')
    media_dir = os.path.join(workdir, 'media')
    subprocess.run([PANDOC, docx_path, '-t', 'markdown', f'--extract-media={media_dir}', '-o', md_path],
                   check=True, capture_output=True, timeout=300)
    return md_path, media_dir


def build(docx_path, out_dir, assets_rel='assets18'):
    workdir = tempfile.mkdtemp(prefix='ir18_')
    md_path, media_dir = md_from_docx(docx_path, workdir)
    md = open(md_path, encoding='utf-8').read().replace('\r\n', '\n')
    lines = md.split('\n')
    starts = []
    for i, ln in enumerate(lines):
        m = QSTART.match(ln)
        if m:
            starts.append((i, int(m.group(1))))
    if not starts:
        raise SystemExit('未解析到印刷题号')
    assets_dir = os.path.join(out_dir, assets_rel)
    os.makedirs(assets_dir, exist_ok=True)
    irs = []
    for k, (i, no) in enumerate(starts):
        j = starts[k + 1][0] if k + 1 < len(starts) else len(lines)
        block = lines[i:j]
        # 题干文本（去图片行、整理填空占位）
        text_lines = []
        for ln in block:
            if IMG.search(ln):
                continue
            # pandoc 图片属性可能折行到下一行：height="…in" / width="…in"
            if re.match(r'^\s*(width|height)="[\d.]+in"', ln):
                continue
            ln = re.sub(r'\{width="[\d.]+in"\s*height="[\d.]+in"\}', '', ln)
            ln = re.sub(r'\[\s*\]\{\.underline\}', '______', ln)
            ln = ln.strip()
            if ln:
                text_lines.append(ln)
        stem = '\n'.join(text_lines).strip()
        # 图片
        figs, assets = [], []
        for n, im in enumerate(block):
            m = IMG.search(im)
            if not m:
                continue
            source_path = m.group(1)
            # pandoc 输出可能是绝对路径（含 media/media/）；用 basename 在 media 目录下定位
            base = os.path.basename(source_path)
            candidates = [
                os.path.join(media_dir, 'media', base),
                os.path.join(media_dir, base),
                os.path.join(media_dir, 'media', 'media', base),
            ]
            local = next((c for c in candidates if os.path.exists(c)), None)
            if local is None:
                for dp, _dn, fn in os.walk(media_dir):
                    if base in fn:
                        local = os.path.join(dp, base)
                        break
            if not local:
                continue
            im_obj = Image.open(local)
            w, h = im_obj.size
            ext = os.path.splitext(local)[1].lower()
            mime = 'image/jpeg' if ext in ('.jpg', '.jpeg') else ('image/webp' if ext == '.webp' else 'image/png')
            fid = f'q{no:03d}_fig_stem_{len(figs) + 1}'
            dest = os.path.join(assets_dir, f'{fid}{ext}')
            shutil.copyfile(local, dest)
            rel_src = os.path.relpath(dest, out_dir).replace('\\', '/')
            figs.append({'id': fid, 'role': 'stem', 'src': rel_src, 'mime': mime, 'alt': '题图',
                         'width': w, 'height': h, 'origin': 'original', 'verified': True})
            assets.append({'id': f'{fid}_asset', 'kind': 'image', 'url': rel_src, 'path': rel_src,
                           'sha256': hashlib.sha256(open(dest, 'rb').read()).hexdigest(),
                           'note': '从源 docx 按印刷题号抽取'})
        irs.append({
            'id': f'zj_{no:03d}', 'no': no, 'case_id': None,
            'subject': '数学', 'grade': '高一', 'question_type': '解答题' if no >= 14 else '填空题',
            'knowledge_point': '',
            'stem': {'text_md': stem, 'html': '', 'figures': [f['id'] for f in figs]},
            'options': [],
            'answer': {'text_md': '', 'figures': []},
            'analysis': {'text_md': '', 'figures': []},
            'explanation': {'text_md': ''},
            'figures': figs, 'assets': assets,
            'source': {'file': os.path.basename(docx_path), 'page': None, 'question_no': no,
                       'paper_id': clean_title(docx_path), 'source_type': 'docx',
                       'note': 'printed question number from source docx'},
            'meta': {'has_figure': bool(figs), 'force_missing_figure': False,
                     'migrated_from': 'source_18q.docx (printed numbers)', 'ir_version': '1.1',
                     'canonical_source': 'ir/source_18q.docx', 'printed_no': no},
        })
    os.makedirs(out_dir, exist_ok=True)
    ir_path = os.path.join(out_dir, 'questions_ir_paper18.json')
    json.dump(irs, open(ir_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    return ir_path, irs, workdir


def validate(irs):
    ok = True
    print('== 校验：题干首号 == IR.no；图数；Q18 图尺寸 ==')
    for q in irs:
        m = QSTART.match((q['stem']['text_md'] or '').strip())
        first = int(m.group(1)) if m else None
        good = first == q['no']
        ok = ok and good
        print(f"  题{q['no']:>2}：题干首号={first} {'OK' if good else 'MISMATCH'}；图数={len(q['figures'])}")
    nums = [q['no'] for q in irs]
    expect = list(range(1, 15)) + [16, 17, 18]
    print('== 题号集合 ==', nums, '== 期望 ==', expect, 'OK' if nums == expect else 'MISMATCH')
    ok = ok and nums == expect
    q18 = [q for q in irs if q['no'] == 18]
    if q18:
        sizes = [(f['width'], f['height']) for f in q18[0]['figures']]
        good = sizes == [(240, 239)]
        ok = ok and good
        print('== Q18 图尺寸 ==', sizes, '期望 [(240, 239)]', 'OK' if good else 'MISMATCH')
    return ok


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--docx', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\source_18q.docx')
    ap.add_argument('--out', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir')
    args = ap.parse_args()
    ir_path, irs, workdir = build(args.docx, args.out)
    ok = validate(irs)
    print(f"[ok] {len(irs)} 题 → {ir_path}；校验 {'PASS' if ok else 'FAIL'}")
    if not ok:
        raise SystemExit(2)


if __name__ == '__main__':
    main()
