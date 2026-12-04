# -*- coding: utf-8 -*-
"""
1000 题样本验证：确认净化判定不误伤、留下的题确实健康。只读。
"""
from __future__ import annotations

import base64
import json
import re
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"


def ssh(cmd, timeout=300):
    r = subprocess.run(["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", REMOTE, cmd],
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if r.returncode: raise RuntimeError(r.stderr[-500:])
    return (r.stdout or "").strip()


dead = {x["id"] for x in json.load(open(Path(__file__).parent / "qa_deadlist.json", encoding="utf-8"))}
# 随机抽 1000 道活跃题（排除已在死名单的）
import json as _json
_dead_ids = [x["id"] for x in _json.load(open(Path(__file__).parent / "qa_deadlist.json", encoding="utf-8"))]
_excl = ",".join("'" + i.replace("'", "") + "'" for i in _dead_ids)
sql = f"""
SELECT json_agg(t) FROM (
  SELECT id, content FROM teacher_question_bank
  WHERE COALESCE(is_dirty,false)=false AND COALESCE(is_invalid,false)=false
    AND id NOT IN ({_excl})
  ORDER BY random() LIMIT 1000
) t;
"""
b64 = base64.b64encode(sql.encode()).decode()
ssh(f"echo {b64} | base64 -d > /tmp/qa_val.sql")
raw = ssh("sudo -u postgres psql -d teacherapi -At -f /tmp/qa_val.sql")
rows = json.loads(raw or "[]")

healthy, suspicious = 0, []
for row in rows:
    qid, content = row["id"], row.get("content") or ""
    if qid in dead:
        suspicious.append((qid, "已被判死刑却出现在样本", content[:80])); continue
    # 五项健康自检
    if (len(content) - len(content.replace("$", ""))) % 2 == 1:
        suspicious.append((qid, "$未闭合", content[:80])); continue
    if content.count("$$") % 2 == 1:
        suspicious.append((qid, "$$未闭合", content[:80])); continue
    if re.search(r"[{}|^\\]{12,}", content) and not re.search(r"[\u4e00-\u9fff]", content):
        suspicious.append((qid, "疑似乱码", content[:80])); continue
    if "<img" in content:
        # 有图题：确认 URL 合法
        m = re.search(r'<img[^>]+src=["\']([^"\']+)["\']', content)
        if not m or not m.group(1).startswith(("http", "data:", "/storage")):
            suspicious.append((qid, "图片URL异常", content[:80])); continue
    healthy += 1

print(f"[SAMPLE] 抽样1000道 → 健康 {healthy} / 可疑 {len(suspicious)}")
for s in suspicious[:10]: print("  ", s)
print("[VERDICT]", "PASS" if len(suspicious) == 0 else "REVIEW_NEEDED")
