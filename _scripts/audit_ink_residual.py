# -*- coding: utf-8 -*-
"""real01-11 逐图 ink_residual 审计 + 单图 parse 耗时基线（P50/P95）。"""
import base64
import glob
import json
import os
import subprocess

import cv2
import fitz
import numpy as np

BASE = r"E:\华祺云师AI\_eval\round3_acceptance\real_20261205_template"
PY = r"E:\华祺云师AI\_poc\tight_visual\.venv\Scripts\python.exe"
CLEAN = r"E:\华祺云师AI\teacher-api\server\paperTools\figure_clean.py"
OUT = r"E:\华祺云师AI\_eval\round3_acceptance"

rows = []
parse_ms = []
for i in range(1, 12):
    rid = f"real{i:02d}"
    res_p = os.path.join(BASE, f"{rid}_result.json")
    pdf_p = os.path.join(BASE, f"{rid}.pdf")
    res = json.load(open(res_p, encoding="utf-8")) if os.path.isfile(res_p) else {}
    if res.get("parseMs"):
        parse_ms.append(int(res["parseMs"]))
    figs = res.get("figures") or []
    entry = {"id": rid, "figures": len(figs), "figure_sources": [f.get("source") for f in figs], "images": []}
    if os.path.isfile(pdf_p):
        doc = fitz.open(pdf_p)
        idx = 0
        for pno, page in enumerate(doc):
            for info in page.get_images(full=True):
                try:
                    pix = fitz.Pixmap(doc, info[0])
                    if pix.width < 40 or pix.height < 40:
                        continue
                    if pix.n > 4:
                        pix = fitz.Pixmap(fitz.csRGB, pix)
                    tmp = os.path.join(BASE, f"_ink_{rid}_{idx}.png")
                    pix.save(tmp)
                    payload = json.dumps({"image": base64.b64encode(open(tmp, "rb").read()).decode(),
                                          "mode": "strong", "scale": 900})
                    r = subprocess.run([PY, CLEAN], input=payload, capture_output=True, text=True, encoding="utf-8")
                    st = json.loads(r.stdout).get("stats", {}) if r.stdout else {}
                    colored = float(st.get("colored_pen_ratio") or 0)
                    residual = 1 if colored > 0.002 else 0
                    entry["images"].append({"page": pno + 1, "w": pix.width, "h": pix.height,
                                            "colored_pen_ratio": round(colored, 5),
                                            "ink_residual": residual,
                                            "inkLayer": st.get("inkLayer")})
                    idx += 1
                except Exception as e:
                    entry["images"].append({"page": pno + 1, "error": str(e)[:120]})
    entry["ink_residual_max"] = max([x.get("ink_residual", 0) for x in entry["images"]] or [0])
    rows.append(entry)

parse_ms_sorted = sorted(parse_ms)
def pct(p):
    if not parse_ms_sorted:
        return None
    k = (len(parse_ms_sorted) - 1) * p
    f = int(k); c = min(f + 1, len(parse_ms_sorted) - 1)
    return round(parse_ms_sorted[f] + (parse_ms_sorted[c] - parse_ms_sorted[f]) * (k - f), 1)

timing = {"metric": "parseMs (single image parse; PDF generation not separately timed)",
          "n": len(parse_ms_sorted), "values_ms": parse_ms_sorted,
          "P50_ms": pct(0.5), "P95_ms": pct(0.95),
          "note": "baseline only; no gate; caching/async later"}
audit = {"source_dir": BASE, "items": rows,
         "figure_count": sum(r["figures"] for r in rows),
         "images_with_residual": [{"id": r["id"], "max": r["ink_residual_max"],
                                   "images": [x for x in r["images"] if x.get("ink_residual")]}
                                  for r in rows if r["ink_residual_max"] > 0],
         "timing": timing}
json.dump(audit, open(os.path.join(OUT, "INK_AUDIT_20261205.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
json.dump(timing, open(os.path.join(OUT, "TIMING_BASELINE_20261205.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(json.dumps({"figure_count": audit["figure_count"],
                  "residual_items": audit["images_with_residual"],
                  "timing": timing}, ensure_ascii=False, indent=1))
