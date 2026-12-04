"""从线上题库只读拉取 20 道灰度题（复杂立体几何 / 函数图象 / 多解法）。"""
import json
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
PEM = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
HOST = "ubuntu@106.54.29.9"

SQL = r"""
SELECT json_agg(t) FROM (
  SELECT id, grade, difficulty, knowledge_point, source,
         regexp_replace(regexp_replace(content, '\s+', ' ', 'g'), '<[^>]+>', '', 'g') AS content,
         regexp_replace(regexp_replace(COALESCE(analysis,''), '\s+', ' ', 'g'), '<[^>]+>', '', 'g') AS analysis
  FROM teacher_question_bank
  WHERE subject = '数学'
    AND COALESCE(is_dirty,false)=false AND COALESCE(is_invalid,false)=false
    AND length(trim(content)) > 40
    AND (
      content ~ '正方体|棱柱|棱锥|空间直角坐标系|二面角|外接球|正六边形'
      OR content ~ '函数图象|函数图像|导函数|曲线.*交点'
      OR analysis ~ '法一|法二|解法一|解法二'
    )
  ORDER BY random() LIMIT 20
) t;
"""


def ssh(cmd: str) -> str:
    r = subprocess.run(
        ["ssh", "-i", PEM, "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=20", HOST, cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
    )
    if r.returncode:
        raise RuntimeError(r.stderr[:500])
    return r.stdout.strip()


def main():
    remote_sql = "/tmp/gray_fetch.sql"
    # 用 base64 传 SQL，避免中文/引号转义问题
    import base64
    b64 = base64.b64encode(SQL.encode("utf-8")).decode("ascii")
    ssh(f"echo {b64} | base64 -d > {remote_sql}")
    raw = ssh(f"sudo -u postgres psql -d teacherapi -A -t -f {remote_sql}")
    data = json.loads(raw)
    out = HERE / "gray_questions.json"
    out.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[FETCH] {len(data)} 道灰度题 → {out}")
    for i, q in enumerate(data[:3], 1):
        print(f"  {i}. [{q['id'][:8]}] {q['content'][:90]}")


if __name__ == "__main__":
    main()
