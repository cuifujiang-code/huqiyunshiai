# -*- coding: utf-8 -*-
"""WorkBuddy 冻结集 19 条 eval 复跑：leakage -> hash -> eval -> 一级/二级一致率。"""
import json
import os
import urllib.request

BASE = os.environ.get("PAPER_BASE_URL", "https://huqiyunshiai.online")
TOKEN = os.environ.get("PAPER_EVAL_TOKEN", "").strip()
HERE = r"E:\华祺云师AI\_eval\diagnosis_eval_input\wb_maincause"
if not TOKEN:
    raise SystemExit("PAPER_EVAL_TOKEN 未设置")
blind = json.load(open(os.path.join(HERE, "blind52_v2_input_19.json"), encoding="utf-8"))["items"]
gold = json.load(open(os.path.join(HERE, "gold52_v2_provisional_19.json"), encoding="utf-8"))["items"]
manifest = json.load(open(os.path.join(HERE, "frozen_v2_manifest.json"), encoding="utf-8"))
gold_by = {x["id"]: x for x in gold}
cohort = manifest["acceptance"]["level1_primary"]["cohort_ids"]

payload_items = []
for it in blind:
    payload_items.append({
        "id": it["id"],
        "stem": it.get("stem", ""),
        "standardAnswer": it.get("standard_answer", ""),
        "studentProcess": it.get("student_process", ""),
        "fullScore": 10,
    })
body = json.dumps({"items": payload_items, "concurrency": 3}).encode("utf-8")
req = urllib.request.Request(BASE + "/api/paper/diagnose/eval", data=body,
                             headers={"Content-Type": "application/json", "x-eval-token": TOKEN},
                             method="POST")
with urllib.request.urlopen(req, timeout=600) as r:
    resp = json.loads(r.read().decode("utf-8"))
res_by = {str(x.get("id")): x for x in resp.get("results", [])}

DIM = {"K1": "K", "K2": "K", "K3": "K", "A1": "A", "A2": "A", "A3": "A", "A4": "A", "A5": "A",
       "P1": "P", "P2": "P", "P3": "P", "P4": "P", "NA": "NA", "": "NA", None: "NA"}

rows = []
level1_ok = 0
for it in blind:
    pid = it["id"]
    model = (res_by.get(pid) or {}).get("result") or {}
    mc = model.get("mainCause")
    g = gold_by.get(pid, {})
    gc = g.get("suggested_code")
    dim_model, dim_gold = DIM.get(mc, "NA"), DIM.get(gc, "NA")
    l1 = dim_model == dim_gold
    l2 = (mc or "NA") == (gc or "NA")
    if pid in cohort and l1:
        level1_ok += 1
    rows.append({"id": pid, "gold": gc, "gold_dim": dim_gold, "model": mc, "model_dim": dim_model,
                 "level1_match": l1, "level2_match": l2, "in_cohort": pid in cohort,
                 "correct": model.get("correct"), "evidence": model.get("evidence")})
out = {"frozen": "v2_frozen_20261205", "leakage_scan": json.load(open(os.path.join(HERE, "leakage_scan.json"), encoding="utf-8"))["status"],
       "item_count": len(blind), "cohort_size": len(cohort),
       "level1": {"matched": level1_ok, "total": len(cohort), "rate": f"{level1_ok}/{len(cohort)}"},
       "level2": {"matched": sum(1 for r in rows if r["level2_match"]), "total": len(rows)},
       "PP002": next((r for r in rows if r["id"] == "PP002"), None),
       "PP004": next((r for r in rows if r["id"] == "PP004"), None),
       "rows": rows, "raw": resp}
json.dump(out, open(os.path.join(HERE, "eval_wb19_result.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(json.dumps({k: out[k] for k in ("leakage_scan", "item_count", "level1", "level2", "PP002", "PP004")}, ensure_ascii=False, indent=1))
