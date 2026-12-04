#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
pdf_pages.py —— PDF 逐页渲染成 PNG（base64）
用法：python3 pdf_pages.py <pdf_path> [dpi] [max_pages]
输出：{"ok":true,"pages":[{"index":1,"width":1240,"height":1754,"base64":"..."}]}
"""
import sys, json, base64, io

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "缺少 PDF 路径"}))
        return
    path = sys.argv[1]
    dpi = int(sys.argv[2]) if len(sys.argv) > 2 else 160
    max_pages = int(sys.argv[3]) if len(sys.argv) > 3 else 20
    try:
        import fitz  # PyMuPDF
    except Exception as e:
        print(json.dumps({"ok": False, "error": "PyMuPDF 不可用: %s" % e}))
        return
    try:
        doc = fitz.open(path)
    except Exception as e:
        print(json.dumps({"ok": False, "error": "打不开 PDF: %s" % e}))
        return
    pages = []
    try:
        n = min(len(doc), max_pages)
        for i in range(n):
            page = doc.load_page(i)
            zoom = dpi / 72.0
            pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), alpha=False)
            png = pix.tobytes("png")
            try:
                text = page.get_text("text") or ""
            except Exception:
                text = ""
            pages.append({
                "index": i + 1,
                "width": pix.width,
                "height": pix.height,
                "base64": base64.b64encode(png).decode("ascii"),
                "text": text,
            })
    except Exception as e:
        print(json.dumps({"ok": False, "error": "渲染失败: %s" % e}))
        return
    finally:
        try:
            doc.close()
        except Exception:
            pass
    print(json.dumps({"ok": True, "count": len(pages), "pages": pages}))

if __name__ == "__main__":
    main()
