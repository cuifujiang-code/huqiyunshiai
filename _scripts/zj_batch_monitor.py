# -*- coding: utf-8 -*-
"""
全国高中数学跑批 · 极简监控看板。

统计三件事：
  1) 本地 progress.json：成功 / 失败 / 待处理（失败堆积预警）
  2) 线上 paper 表：重生干净卷累计数
  3) 线上 teacher_question_bank：新增题目数；归档表：脏题隔离数

用法：python zj_batch_monitor.py [--html]
  --html 额外写出 _reports/batch_monitor/index.html（可挂到静态目录看板）
"""
from __future__ import annotations

import argparse
import collections
import html
import json
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

PROGRESS = Path(r"D:\华祺云师_考情卷库\zj_clean_regen_progress.json")
RUN_LOG = Path(r"E:\华祺云师AI\_reports\clean_regen_full_run.log")
OUT = Path(r"E:\华祺云师AI\_reports\batch_monitor")
SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"

SQL = r"""
SELECT 'papers' AS k, count(*)::text AS v FROM paper WHERE tags::text LIKE '%zj_clean_regen%'
UNION ALL
SELECT 'questions_total', count(*)::text FROM teacher_question_bank WHERE source_type LIKE 'zj%'
UNION ALL
SELECT 'questions_24h', count(*)::text FROM teacher_question_bank
  WHERE source_type LIKE 'zj%' AND created_at > now() - interval '24 hours'
UNION ALL
SELECT 'dirty_archived_24h', count(*)::text FROM teacher_question_bank_invalid
  WHERE archived_at > now() - interval '24 hours'
UNION ALL
SELECT 'dirty_active', count(*)::text FROM teacher_question_bank
  WHERE is_dirty = true
UNION ALL
SELECT 'dirty_active_new', count(*)::text FROM teacher_question_bank
  WHERE is_dirty = true AND source_type LIKE 'zj%' AND created_at >= '2026-11-29'
;

"""


def query_db():
    try:
        r = subprocess.run(
            ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", REMOTE,
             "sudo -u postgres psql -d teacherapi -At -c " + '"' + SQL.replace("\n", " ") + '"'],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
        out = {}
        for line in (r.stdout or "").splitlines():
            if "|" in line:
                k, v = line.split("|", 1)
                out[k.strip()] = v.strip()
        return out, (r.stderr or "")[-200:]
    except Exception as e:
        return {}, str(e)[:200]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--html", action="store_true")
    args = ap.parse_args()

    p = json.loads(PROGRESS.read_text(encoding="utf-8")) if PROGRESS.exists() else {"files": {}}
    statuses = collections.Counter(v.get("status") for v in p.get("files", {}).values())
    db, err = query_db()
    succeeded = statuses.get("success", 0)
    failed = statuses.get("failed", 0)
    total = sum(statuses.values())
    q_count = int(db.get("questions_total") or 0)
    paper_count = int(db.get("papers") or 0)

    # 按更新时间倒序统计「连续失败」，这是用户定义的停跑阈值
    ordered = sorted(p.get("files", {}).items(), key=lambda kv: kv[1].get("updated_at") or "")
    streak = 0
    for _, v in reversed(ordered):
        if v.get("status") == "failed":
            streak += 1
        else:
            break
    recent20_failed = sum(1 for _, v in ordered[-20:] if v.get("status") == "failed")
    last_error = next((v.get("error") or "" for _, v in reversed(ordered)
                       if v.get("status") == "failed"), "")

    log_text = RUN_LOG.read_text(encoding="utf-8", errors="replace") if RUN_LOG.exists() else ""
    m_queue = re.search(r"\[INFO\]\s*待重构\s*(\d+)\s*份", log_text)
    queue_total = int(m_queue.group(1)) if m_queue else total
    batch_done = "[DONE] 状态分布" in log_text[-20000:]

    def n(k, default=0):
        try: return int(db.get(k, default))
        except Exception: return default

    alert = "正常"
    if streak >= 10:
        alert = "STOP_BATCH：连续失败达到阈值，需立即停跑排查"
    elif failed > 10 and failed / max(1, total) > 0.05:
        alert = "失败堆积，需排查"
    if n("dirty_active_new") > 0:
        alert += "；新入库活跃脏题待终期清洗"

    lines = [
        f"时间：{datetime.now():%Y-%m-%d %H:%M:%S}",
        f"本地队列：总 {queue_total}，已处理 {total}，成功 {succeeded}，失败 {failed}，处理中 {statuses.get('processing', 0)}",
        f"线上干净卷：{paper_count} 份；题库 zj 来源：{q_count} 道（24h 新增 {n('questions_24h')}）",
        f"脏题：24h 归档 {n('dirty_archived_24h')} 道；本轮新增待清洗 {n('dirty_active_new')} 道；历史活跃残留 {n('dirty_active')} 道",
        f"状态：{alert}",
        f"CONSECUTIVE_FAILED={streak}",
        f"RECENT20_FAILED={recent20_failed}",
        f"BATCH_DONE={1 if batch_done else 0}",
    ]
    if streak >= 10:
        lines.append("ALERT=STOP_BATCH")
        lines.append("LAST_ERROR=" + last_error[:300])
    if err: lines.append("DB错误：" + err)
    print("\n".join(lines))

    if args.html:
        OUT.mkdir(parents=True, exist_ok=True)
        rows = "".join(f"<div class='row'>{html.escape(x)}</div>" for x in lines)
        page = """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="3600"><title>华祺云师AI · 跑批监控</title>
<style>body{font-family:system-ui;background:#F5F7FA;color:#1D2129;padding:32px}
.box{max-width:880px;margin:auto;background:#fff;border:1px solid #E5E6EB;border-radius:12px;padding:28px}
h1{font-size:20px;margin:0 0 20px}.row{padding:12px 0;border-bottom:1px solid #F2F3F5;font-size:14px}
.row:last-child{border:0}</style></head><body><div class="box"><h1>全国高中数学跑批 · 监控看板</h1>
__ROWS__</div></body></html>""".replace("__ROWS__", rows)
        (OUT / "index.html").write_text(page, encoding="utf-8")
        print("HTML", OUT / "index.html")


if __name__ == "__main__":
    main()
