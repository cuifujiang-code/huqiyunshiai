#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""validate_eval_input.py — 校验两份评测输入 JSON（字段齐全、无标签泄漏）并生成 MANIFEST/zip。

用法：python _scripts/validate_eval_input.py [eval_dir]
默认目录：_eval/diagnosis_eval_input
"""
import datetime
import hashlib
import json
import os
import sys
import zipfile

DEFAULT_BASE = r"E:\华祺云师AI\_eval\diagnosis_eval_input"
FILES = ["real01_04_student_process.json", "diagnosis_records_dedup.json"]
REQUIRED = ["paper_id", "no", "stem", "standard_answer", "student_process", "process_source"]
FORBIDDEN_TOKENS = ["error_cause", "errorcause", "evidence", "correct", "score", "dimension",
                    "maincause", "main_cause", "secondarycause", "secondary_cause", "confidence",
                    "undetermined", "firstfailstep", "first_fail_step", "label", "verdict", "judgement"]


def scan_keys(obj, path, bad):
    if isinstance(obj, dict):
        for k, v in obj.items():
            kl = str(k).lower()
            if any(tok in kl for tok in FORBIDDEN_TOKENS):
                bad.append(f"{path}.{k}")
            scan_keys(v, f"{path}.{k}", bad)
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            scan_keys(v, f"{path}[{i}]", bad)


def main():
    base = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_BASE
    all_ok = True
    manifest = {"generatedAt": datetime.datetime.now().isoformat(timespec="seconds"),
                "files": {}, "schema": {"fields": REQUIRED, "forbidden_label_keys": FORBIDDEN_TOKENS,
                                        "notes": "供 WorkBuddy 评测；不含任何标签/判分/错因/证据字段"},
                "checks": {}}
    for fn in FILES:
        p = os.path.join(base, fn)
        if not os.path.isfile(p):
            print(f"[fail] 缺少 {fn}")
            all_ok = False
            continue
        data = json.load(open(p, encoding="utf-8"))
        issues = []
        if not isinstance(data, list) or not data:
            issues.append("不是非空数组")
        for i, item in enumerate(data if isinstance(data, list) else []):
            if not isinstance(item, dict):
                issues.append(f"[{i}] 不是对象")
                continue
            for f in REQUIRED:
                if f not in item:
                    issues.append(f"[{i}] 缺字段 {f}")
            if not str(item.get("stem") or "").strip():
                issues.append(f"[{i}] stem 为空")
            if not str(item.get("student_process") or "").strip():
                issues.append(f"[{i}] student_process 为空")
        bad_keys = []
        scan_keys(data, fn, bad_keys)
        if bad_keys:
            issues.append(f"标签泄漏 key: {bad_keys[:10]}")
        sha = hashlib.sha256(open(p, "rb").read()).hexdigest()
        manifest["files"][fn] = {"count": len(data) if isinstance(data, list) else None,
                                 "sha256": sha, "issues": issues}
        manifest["checks"][fn] = {"pass": not issues, "issue_count": len(issues)}
        print(fn, "count", len(data) if isinstance(data, list) else "?", "| pass", not issues,
              "| issues", issues[:5])
        all_ok = all_ok and not issues
    manifest["all_pass"] = all_ok
    json.dump(manifest, open(os.path.join(base, "MANIFEST.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    zpath = os.path.join(base, "diagnosis_eval_input.zip")
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for fn in FILES + ["MANIFEST.json"]:
            p = os.path.join(base, fn)
            if os.path.isfile(p):
                z.write(p, fn)
    print("zip", zpath, os.path.getsize(zpath), "bytes", "| all_pass", all_ok)
    if not all_ok:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
