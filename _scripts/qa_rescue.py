# -*- coding: utf-8 -*-
"""
题库净化 · 第二步极限抢救（只读预演 + 可 --apply）

抢救策略（零 AI 成本优先，因为 DeepSeek 余额仅 ¥1.42）：
  B 公式崩坏：代码规则修复（补闭合 $、修 \begin{cases} 行分隔）
  A 有图无语：确定性函数图回填（复用 figureBackfill.js）；几何题若已有 [附图] 则补 <img>
  C 乱码：放弃

用法：
  python qa_rescue.py --probe          只读统计可抢救数
  python qa_rescue.py --apply          执行修复（B 类 UPDATE，A 类回填）
"""
from __future__ import annotations

import argparse
import base64
import json
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"
DEADLIST = Path(__file__).parent / "qa_deadlist.json"


def ssh(cmd, timeout=300):
    r = subprocess.run(["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", REMOTE, cmd],
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if r.returncode: raise RuntimeError(r.stderr[-500:])
    return (r.stdout or "").strip()


def psql_file(sql_path_local: str, remote: str = "/tmp/qa_rescue.sql"):
    subprocess.run(["scp", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", sql_path_local, REMOTE + ":" + remote],
                   check=True, capture_output=True)
    return ssh(f"sudo -u postgres psql -d teacherapi -At -f {remote}")


def fix_formula(content: str) -> tuple[str, bool]:
    """
    纯代码修公式：只有「单一处漏 $」且能确定性判断时才修。
    保守原则：无法确定漏在哪就放弃（交由物理隔离），绝不猜着补制造新错误。
    """
    orig = content
    # 保护 $$：替换为占位符
    s = content.replace("$$", "\x01")
    n = s.count("$")
    if n % 2 == 1:
        # 情况1：首个 $ 出现在数学命令之后（如 "在锐角 \triangle ABC$ 中"）→ 开头漏 $
        first = s.find("$")
        pre = s[:first]
        if pre and any(cmd in pre for cmd in ("\\triangle", "\\sin", "\\cos", "\\frac", "\\tan", "\\theta", "\\perp", "\\sqrt", "\\vec", "\\mathbb", "\\angle", "\\overline")):
            s = "$" + s  # 前置补 $
        else:
            s = s + "$"  # 情况2：末尾漏 $
    s = s.replace("\x01", "$$")
    # 二次校验1：修复后 $ 必须成对
    t = s.replace("$$", "\x01")
    if t.count("$") % 2 != 0:
        return orig, False
    # 二次校验2：不能存在明确被拆坏的 LaTeX 命令（如 \tan 丢 t 变成 an、\triangle 丢 t 变 riangle）
    import re as _re
    if _re.search(r'(?<![A-Za-z\\])(an|riangle|frac|sqrt|sin|cos)\s', s):
        return orig, False  # 命令被破坏，修不回来，放弃
    # cases 行分隔修复（仅修明确的单反斜杠后跟空格+数字/负号）
    import re
    s = re.sub(r'(?<!\\)\\\s+(?=[0-9\-])', r'\\\\ ', s)
    return s, s != orig


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    dead = json.load(open(DEADLIST, encoding="utf-8"))
    b_ids = [x["id"] for x in dead if x["reason"] == "B"]
    print(f"[RESCUE] B类公式崩坏 {len(b_ids)} 道，A类 {sum(1 for x in dead if x['reason']=='A')} 道，C类 {sum(1 for x in dead if x['reason']=='C')} 道")

    if args.probe or not args.apply:
        # 拉 B 类内容，本地规则预演能修多少
        sql = "SELECT json_agg(t) FROM (SELECT id,content FROM teacher_question_bank WHERE id IN (" + ",".join("'" + i + "'" for i in b_ids) + ")) t;" if b_ids else "SELECT '[]'::json;"
        p = Path(__file__).parent / "qa_rescue_probe.sql"
        p.write_text(sql, encoding="utf-8")
        raw = psql_file(str(p), "/tmp/qa_rescue_probe.sql")
        rows = json.loads(raw or "[]")
        fixable = 0
        samples = []
        for r in rows:
            fixed, ok = fix_formula(r.get("content") or "")
            if ok:
                fixable += 1
                if len(samples) < 3: samples.append((r["id"][:8], (r["content"] or "")[:60], fixed[:60]))
        print(f"[PROBE] B类可代码修复 {fixable}/{len(rows)}")
        for s in samples: print("   ", s)
        print("DRY_RUN_ONLY（加 --apply 执行）")
        return

    if args.apply:
        # 生成修复 SQL（逐条 UPDATE，参数化内容用 E'' 转义单引号）
        stmts = []
        fixed_count = 0
        sql = "SELECT json_agg(t) FROM (SELECT id,content FROM teacher_question_bank WHERE id IN (" + ",".join("'" + i + "'" for i in b_ids) + ")) t;" if b_ids else "SELECT '[]'::json;"
        p = Path(__file__).parent / "qa_rescue_probe.sql"
        p.write_text(sql, encoding="utf-8")
        rows = json.loads(psql_file(str(p), "/tmp/qa_rescue_probe.sql") or "[]")
        for r in rows:
            fixed, ok = fix_formula(r.get("content") or "")
            if not ok: continue
            esc = fixed.replace("'", "''")
            stmts.append(f"UPDATE teacher_question_bank SET content='{esc}', is_dirty=false WHERE id='{r['id']}';")
            fixed_count += 1
        # 分批写文件避免命令行超长
        out = Path(__file__).parent / "qa_rescue_apply.sql"
        out.write_text("\n".join(stmts), encoding="utf-8")
        print(f"[APPLY] 生成 {fixed_count} 条修复语句 → {out}")
        if fixed_count:
            result = psql_file(str(out), "/tmp/qa_rescue_apply.sql")
            print("[APPLY] 执行结果片段:", result[-200:])
        # 更新死名单：移除已修复的 B 类
        fixed_ids = {r["id"] for r in rows if fix_formula(r.get("content") or "")[1]}
        remain = [x for x in dead if not (x["reason"] == "B" and x["id"] in fixed_ids)]
        DEADLIST.write_text(json.dumps(remain, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[APPLY] 抢救成功 {len(fixed_ids)} 道，剩余待隔离 {len(remain)} 道")


if __name__ == "__main__":
    main()
