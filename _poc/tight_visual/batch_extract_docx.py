# -*- coding: utf-8 -*-
"""从旧讲义 DOCX 提取真实题目 + 原生配图，供新架构跑批。"""
import json, re, zipfile, base64
from pathlib import Path

DOCX = Path(r'F:\崔福江\2027届高考复习讲义\立体几何中档及培优.docx')
OUT = Path(r'E:\华祺云师AI\_poc\tight_visual\out\batch_media')
OUT.mkdir(parents=True, exist_ok=True)

z = zipfile.ZipFile(DOCX)
rels = z.read('word/_rels/document.xml.rels').decode('utf-8')
relmap = {m.group(1): m.group(2) for m in re.finditer(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', rels)}
xml = z.read('word/document.xml').decode('utf-8')

paras = re.findall(r'<w:p\b[\s\S]*?</w:p>', xml)
items = []
current = None
for p in paras:
    text = ''.join(a or b for a, b in re.findall(
        r'<w:t[^>]*>([\s\S]*?)</w:t>|<m:t[^>]*>([\s\S]*?)</m:t>', p))
    text = re.sub(r'<[^>]+>', '', text)
    text = text.replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>').strip()
    imgs = []
    for rid in re.findall(r'<a:blip[^>]*r:embed="(rId\d+)"', p):
        target = relmap.get(rid, '')
        if target.startswith('media/'):
            imgs.append(target)
    if re.match(r'^例\s*\d+', text) or re.match(r'^\d+[\.、]', text):
        if current and current['stem']:
            items.append(current)
        current = {'stem': text, 'images': imgs[:], 'source': 'docx'}
    elif current is not None:
        if imgs and len(current['images']) < 2:
            current['images'].extend(imgs)
        if text and len(current['stem']) < 600:
            current['stem'] += ' ' + text[:160]
if current and current['stem']:
    items.append(current)

# 抽取真实图片文件
manifest = []
for i, q in enumerate(items[:12]):
    stem = q['stem'][:500]
    dyn = bool(re.search(r'翻折|折叠|动点|旋转|轨迹|参数|\bt\b|角度.*变化', stem))
    files = []
    for j, rel in enumerate(q['images'][:2]):
        name = 'q%02d_%d_%s' % (i, j, Path(rel).name)
        data = z.read('word/' + rel)
        (OUT / name).write_bytes(data)
        files.append(str(OUT / name))
    manifest.append({'idx': i, 'stem': stem, 'images': files, 'dynamic_keyword': dyn})

payload = Path(r'E:\华祺云师AI\_poc\tight_visual\out\batch_questions.json')
payload.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
print('paragraphs', len(paras), 'questions', len(items), 'manifest', len(manifest))
print('with images', sum(1 for m in manifest if m['images']), 'dynamic keywords', sum(1 for m in manifest if m['dynamic_keyword']))
for m in manifest[:5]:
    print(m['idx'], 'imgs=', len(m['images']), 'dyn=', m['dynamic_keyword'], m['stem'][:75])
