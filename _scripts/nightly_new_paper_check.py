# -*- coding: utf-8 -*-
"""nightly_new_paper_check.py — 夜间新测试集回归门禁（p1-p4 / v2.5）

门禁（v2.5 口径）：
  - 20 题、1–20、4–5 页、非末页填充 ≥70%；
  - Q10/Q13 vector_traced：SSIM≥0.9、ink_residual=0；
  - 关键标注齐全、虚线数量与原图一致；
  - 学生手绘 0 入卷。
失败 exit 1，nightly 自动重试一次。
"""
import json
import os
import sys

REPO = r"E:\华祺云师AI"
BASE = os.path.join(REPO, r"_eval\round3_acceptance\new_paper")
ACC = os.path.join(BASE, "new_paper_acceptance_v25.json")
PDF = os.path.join(BASE, "new_paper_rebuild.pdf")
ALLOWED = {"clean", "vector_traced", "student_drawing_blank"}
Q10_LABELS = {"A", "B", "C", "D", "A1", "B1", "C1", "D1", "E", "F"}
Q13_LABELS = {"A", "B", "C", "D", "M", "N", "A'"}


def fail(msg):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False)); sys.exit(1)


if not os.path.isfile(ACC): fail("missing new_paper_acceptance_v25.json")
if not os.path.isfile(PDF) or os.path.getsize(PDF) < 100000: fail("missing/small pdf")
acc = json.load(open(ACC, encoding="utf-8"))
pages = int(acc.get("pdf_pages") or 0)
if not (4 <= pages <= 5): fail(f"pdf_pages={pages} not in 4..5")
if (acc.get("questions_found") or []) != list(range(1, 21)): fail("questions != 1..20")
figs = acc.get("figures") or []
byid = {f["id"]: f for f in figs}
for f in figs:
    if f.get("fallback") not in ALLOWED: fail(f"bad fallback {f.get('id')}")
for fid, need in (("p2_f1", Q10_LABELS), ("p3_f1", Q13_LABELS)):
    f = byid.get(fid) or {}
    if f.get("fallback") != "vector_traced": fail(f"{fid} not vector_traced")
    r = f.get("restore") or {}
    if float(r.get("ssim") or 0) < 0.9: fail(f"{fid} ssim<0.9")
    if int(r.get("ink_residual") or 0) != 0: fail(f"{fid} ink residual !=0")
    if not need.issubset(set(r.get("labels") or [])): fail(f"{fid} labels missing")
if int((byid.get("p2_f1", {}).get("restore") or {}).get("dash_count")) != 3:
    fail("Q10 dash_count != 3")
if int((byid.get("p3_f1", {}).get("restore") or {}).get("dash_count")) != 0:
    fail("Q13 dash_count != 0")
checks = acc.get("checks") or {}
for k in ("twenty_questions_1_20", "pages_4_5", "nonlast_fill_ge_70",
          "q10_labels_complete", "q13_labels_complete", "dash_counts_match",
          "all_ssim_ge_0_9", "all_ink_residual_zero", "student_drawings_zero_included"):
    if checks.get(k) is not True: fail(f"check {k} false")
print(json.dumps({"ok": True, "pages": pages, "fills": acc.get("per_page_fill_pct"),
                  "q10": byid["p2_f1"]["restore"], "q13": byid["p3_f1"]["restore"]}, ensure_ascii=False))
