# -*- coding: utf-8 -*-
"""HTTP 级证明：POST /api/paper/diagnose/eval 传 PP002/PP004，验证 eval 链路执行 main-cause 规则。
用法：设置 PAPER_EVAL_TOKEN 后运行；不打印 token。
"""
import json
import os
import sys
import urllib.request

BASE = os.environ.get("PAPER_BASE_URL", "https://huqiyunshiai.online")
TOKEN = os.environ.get("PAPER_EVAL_TOKEN", "").strip()
if not TOKEN:
    print(json.dumps({"ok": False, "error": "PAPER_EVAL_TOKEN 未设置"}))
    sys.exit(2)

items = json.load(open(r"E:\华祺云师AI\_eval\round3_acceptance\main_cause_http_cases.json", encoding="utf-8"))
body = json.dumps({"items": items, "concurrency": 2}).encode("utf-8")
req = urllib.request.Request(BASE + "/api/paper/diagnose/eval", data=body,
                             headers={"Content-Type": "application/json", "x-eval-token": TOKEN},
                             method="POST")
with urllib.request.urlopen(req, timeout=300) as r:
    raw = r.read().decode("utf-8")
data = json.loads(raw)
out = {"endpoint": BASE + "/api/paper/diagnose/eval", "items": items, "response": data}
json.dump(out, open(r"E:\华祺云师AI\_eval\round3_acceptance\eval_http_pp002_result.json", "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)

results = {str(x.get("id")): x.get("result") or {} for x in data.get("results", [])}
checks = {
    "PP002_false": results.get("PP002", {}).get("correct") is False,
    "PP002_main_cause_A1": results.get("PP002", {}).get("mainCause") == "A1",
    "PP004_false": results.get("PP004", {}).get("correct") is False,
    "PP004_main_cause_K1": results.get("PP004", {}).get("mainCause") == "K1",
}
summary = {"checks": checks, "ok": all(checks.values()),
           "PP002": {k: results.get("PP002", {}).get(k) for k in ("correct", "mainCause", "evidence")},
           "PP004": {k: results.get("PP004", {}).get(k) for k in ("correct", "mainCause", "evidence")}}
json.dump(summary, open(r"E:\华祺云师AI\_eval\round3_acceptance\eval_http_pp002_summary.json", "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)
print(json.dumps(summary, ensure_ascii=False, indent=1))
sys.exit(0 if summary["ok"] else 1)
