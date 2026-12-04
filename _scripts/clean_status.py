# -*- coding: utf-8 -*-
"""
全量清洗任务状态检查（供每日定时播报 / 人工随时调用）

数据源：
  _reports/agent/full_clean_progress.jsonl  每行一道已处理题
  _reports/agent/full_clean_balance.jsonl   余额采样（ts 为 UTC）
  PID 8420                                   清洗进程

输出：结构化中文播报 + 3 元保护线判定。
"""
import json, os, sys
from pathlib import Path

ROOT = Path(r'E:\华祺云师AI')
PROGRESS = ROOT / '_reports/agent/full_clean_progress.jsonl'
BALANCE = ROOT / '_reports/agent/full_clean_balance.jsonl'
TOTAL = 20616
PROTECT_LINE = 3.0

def last_lines(p, n=1):
    if not p.exists():
        return []
    with open(p, encoding='utf-8', errors='ignore') as f:
        out = []
        for line in f:
            out.append(line)
            if len(out) > n:
                out.pop(0)
        return out

def main():
    # 进度
    done = 0
    if PROGRESS.exists():
        with open(PROGRESS, encoding='utf-8', errors='ignore') as f:
            done = sum(1 for _ in f)
    # 余额（取最后一条有效记录）
    bal, bal_ts = None, None
    for line in reversed(last_lines(BALANCE, 20)):
        try:
            d = json.loads(line)
            if 'balance' in d:
                bal = float(d['balance']); bal_ts = d.get('ts'); break
        except Exception:
            continue
    # 进程
    alive = None
    try:
        import subprocess
        r = subprocess.run(['powershell', '-NoProfile', '-Command',
                            '(Get-Process -Id 8420 -ErrorAction SilentlyContinue | Measure-Object).Count'],
                           capture_output=True, text=True, timeout=10)
        alive = r.stdout.strip() == '1'
    except Exception:
        pass

    pct = done / TOTAL * 100 if TOTAL else 0
    rate = None
    # 用最近 100 题的完成速度粗估（从 progress 文件首行 ts 无法直接取，留空由 log 补充）
    print('=== 全量清洗任务播报 ===')
    print(f'进度：{done} / {TOTAL} 题（{pct:.2f}%）')
    print(f'余额：¥{bal:.2f}' if bal is not None else '余额：读取失败')
    if bal_ts:
        print(f'余额采样时间：{bal_ts}（UTC，北京时间 +8h）')
    if alive is not None:
        print(f'清洗进程 PID 8420：{"运行中 ✅" if alive else "已停止 ⚠️"}')
    if bal is not None and bal <= PROTECT_LINE:
        print(f'\n🚨 触发 {PROTECT_LINE:.0f} 元保护线！余额仅 ¥{bal:.2f}，请立即充值 DeepSeek，否则清洗会自我保护停机。')
    elif bal is not None and bal <= PROTECT_LINE + 5:
        print(f'\n⚠️ 余额接近保护线（¥{bal:.2f}），建议尽快充值。')
    else:
        print(f'\n✅ 余额充足，未触发保护线（阈值 ¥{PROTECT_LINE:.0f}）。')

if __name__ == '__main__':
    main()
