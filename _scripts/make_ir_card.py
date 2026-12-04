#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""make_ir_card.py — 由 IR 生成「网页题目卡片」预览（含缺图占位），供 A3 交付/截图。

用法：python _scripts/make_ir_card.py --input <questions_ir.json 或 question_sample.json> --out <html>
"""
import argparse
import json


def esc(s):
    return (s or '').replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')


def figure_html(fig, role_label):
    src = fig.get('src') or ''
    alt = fig.get('alt') or '题图'
    if src.startswith('http'):
        # 远程图：<img> 失败时用 onerror 显示占位
        return (f'<figure class="fig"><img src="{esc(src)}" alt="{esc(alt)}" '
                f'onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\'"/>'
                f'<div class="fig-missing" style="display:none">图缺失占位（{esc(role_label)} · {esc(fig.get("id",""))}）</div></figure>')
    return f'<figure class="fig"><div class="fig-missing">图缺失占位（{esc(role_label)} · {esc(fig.get("id",""))}）</div></figure>'


def render(q, show_answer=True):
    figs = {f['id']: f for f in q.get('figures') or []}
    parts = [f'<div class="card">',
             f'<div class="card-head"><span class="qno">{q.get("no")}．</span>'
             f'<span class="tag">{esc(q.get("question_type"))}</span>'
             f'<span class="tag">{esc(q.get("knowledge_point") or "")}</span>'
             f'<span class="src">来源：{esc(q.get("source",{}).get("file"))}'
             f' p{esc(str(q.get("source",{}).get("page")))} · 第{esc(str(q.get("source",{}).get("question_no")))}题</span></div>']
    for seg in [s for s in ((q.get('stem') or {}).get('text_md') or '').split('\n') if s.strip()]:
        parts.append(f'<p class="stem">{esc(seg)}</p>')
    for fid in (q.get('stem') or {}).get('figures') or []:
        if fid in figs:
            parts.append(figure_html(figs[fid], '题干图'))
    opts = q.get('options') or []
    if opts:
        short = all(len(o.get('text_md') or '') <= 10 for o in opts) and len(opts) <= 4
        cls = 'opt-4' if (short and len(opts) == 4) else 'opt-2x2'
        parts.append(f'<div class="options {cls}">')
        for o in opts:
            parts.append(f'<div class="opt"><b>{esc(o.get("key"))}．</b>{esc(o.get("text_md"))}</div>')
            for fid in o.get('figures') or []:
                if fid in figs:
                    parts.append(figure_html(figs[fid], '选项图'))
        parts.append('</div>')
    if show_answer:
        ans = (q.get('answer') or {}).get('text_md') or '（略）'
        ana = (q.get('analysis') or {}).get('text_md') or '（略）'
        exp = (q.get('explanation') or {}).get('text_md') or ''
        parts.append(f'<div class="answer"><div class="label">【答案】</div><p>{esc(ans)}</p>'
                     f'<div class="label">【分析】</div><p>{esc(ana)}</p>')
        if exp:
            parts.append(f'<div class="label">【详解】</div><p>{esc(exp)}</p>')
        parts.append('</div>')
    parts.append('</div>')
    return '\n'.join(parts)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--input', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\question_sample.json')
    ap.add_argument('--out', default=r'E:\华祺云师AI\_eval\round3_acceptance\ir\question_card_preview.html')
    args = ap.parse_args()
    data = json.load(open(args.input, encoding='utf-8'))
    q = data[0] if isinstance(data, list) else data
    html = f'''<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>题目卡片预览 · IR</title>
<style>
 body{{margin:0;background:#f4f6f8;font-family:"Microsoft YaHei",system-ui,sans-serif;color:#1a1a1a}}
 .wrap{{max-width:980px;margin:24px auto;padding:0 16px}}
 h2{{font-size:18px;margin:0 0 12px;color:#333}}
 .card{{background:#fff;border:1px solid #e2e6ea;border-radius:10px;padding:20px 22px;box-shadow:0 2px 10px rgba(0,0,0,.04)}}
 .card-head{{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin-bottom:10px}}
 .qno{{font-size:19px;font-weight:700}}
 .tag{{font-size:12px;background:#eef3ff;color:#3563b8;border-radius:10px;padding:2px 8px}}
 .src{{margin-left:auto;font-size:12px;color:#888}}
 .stem{{font-size:15.5px;line-height:1.8;margin:6px 0}}
 .fig{{margin:14px auto;text-align:center}}
 .fig img{{max-width:80%;border:1px dashed #d9dde3;border-radius:6px;padding:6px;background:#fff}}
 .fig-missing{{display:flex;align-items:center;justify-content:center;height:120px;max-width:60%;margin:0 auto;
   border:1.5px dashed #d97706;border-radius:8px;color:#b45309;background:#fffbeb;font-size:13px}}
 .options{{display:grid;gap:10px 18px;margin:12px 0}}
 .opt-4{{grid-template-columns:repeat(4,1fr)}}
 .opt-2x2{{grid-template-columns:repeat(2,1fr)}}
 .opt{{font-size:15px;line-height:1.7;background:#fafbfc;border-radius:6px;padding:6px 10px}}
 .answer{{margin-top:16px;border-top:1px solid #eef0f2;padding-top:12px}}
 .label{{font-weight:700;color:#3563b8;font-size:14px;margin:8px 0 2px}}
 .answer p{{font-size:14.5px;line-height:1.8;margin:4px 0 8px;color:#333}}
 .badge{{display:inline-block;font-size:12px;color:#666;margin-bottom:10px;background:#fff;border:1px solid #e2e6ea;border-radius:8px;padding:4px 10px}}
</style></head><body><div class="wrap">
<h2>网页题目卡片 · IR 渲染预览</h2>
<div class="badge">同一份 IR 同时驱动：网页卡片 / 解析版 docx / 学生版 docx；图缺失显示占位而不是空白</div>
{render(q, show_answer=True)}
</div></body></html>'''
    open(args.out, 'w', encoding='utf-8').write(html)
    print('[ok]', args.out)


if __name__ == '__main__':
    main()
