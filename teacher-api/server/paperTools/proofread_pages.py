#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
proofread_pages.py —— 校对台专用：重建 PDF 逐页渲染 + 题号定位锚点

用法：python3 proofread_pages.py <pdf_path> <dpi> <numbers_csv>

输出 JSON：
{"ok":true,"pages":[{"index":1,"width":1240,"height":1754,"base64":"...",
                     "anchors":[{"no":1,"x0":0.08,"y0":0.12,"x1":0.13,"y1":0.14}]}]}

锚点坐标已归一化到 0~1，前端直接按比例叠加热框；定位失败不编造坐标（anchors 里没有该题）。
"""
import base64
import json
import re
import sys


def main():
    if len(sys.argv) < 4:
        print(json.dumps({"ok": False, "error": "need <pdf_path> <dpi> <numbers_csv>"}))
        return
    pdf_path = sys.argv[1]
    dpi = int(sys.argv[2]) if sys.argv[2].isdigit() else 120
    try:
        numbers = [int(x) for x in sys.argv[3].split(',') if x.strip().isdigit()]
    except Exception:
        numbers = []
    try:
        import fitz  # PyMuPDF
    except Exception as exc:
        print(json.dumps({"ok": False, "error": "PyMuPDF 不可用: %s" % exc}))
        return
    try:
        doc = fitz.open(pdf_path)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": "打不开 PDF: %s" % exc}))
        return

    pages = []
    try:
        zoom = dpi / 72.0
        matrix = fitz.Matrix(zoom, zoom)
        for index in range(len(doc)):
            page = doc.load_page(index)
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            anchors = []
            # 只认左页边距处「题号词」：避免 search_for 把 11. 里的 1. 当成第1题
            allowed = set(numbers)
            for word in page.get_text("words"):
                x0, y0, x1, y1, token = word[0], word[1], word[2], word[3], word[4]
                if x0 > 120:
                    continue
                m = re.match(r"^\s*(\d{1,2})\s*[.．、]", token)
                if not m:
                    continue
                no = int(m.group(1))
                if no not in allowed:
                    continue
                if any(a["no"] == no for a in anchors):
                    continue
                anchors.append({
                    "no": no,
                    "x0": round(max(0.0, min(1.0, x0 / page.rect.width)), 5),
                    "y0": round(max(0.0, min(1.0, y0 / page.rect.height)), 5),
                    "x1": round(min(1.0, max(0.0, (x1 + 30) / page.rect.width)), 5),
                    "y1": round(max(0.0, min(1.0, (y1 + 6) / page.rect.height)), 5),
                })
            pages.append({
                "index": index + 1,
                "width": pix.width,
                "height": pix.height,
                "base64": base64.b64encode(pix.tobytes("png")).decode("ascii"),
                "anchors": anchors,
            })
    except Exception as exc:
        print(json.dumps({"ok": False, "error": "渲染失败: %s" % exc}))
        return
    finally:
        try:
            doc.close()
        except Exception:
            pass
    print(json.dumps({"ok": True, "count": len(pages), "pages": pages}))


if __name__ == "__main__":
    main()
