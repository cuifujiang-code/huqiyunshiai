# -*- coding: utf-8 -*-
"""
全国题库跑批 · 静默守护（PID 文件锁版，零黑框零误判）
=======================================================
2026-11-30 二次修复：
- 上一版用 ctypes Toolhelp32 读命令行检测进程，在本机失灵（返回 0），
  导致守护误判无进程、每 120 秒重复拉起一个跑批（WMI 看到 2 个）。
- 本版彻底放弃进程扫描，改为「PID 文件锁」：守护只认自己拉起并写入
  batch_guard.pid 的那个 PID，用 Windows OpenProcess 判断该 PID 是否存活。
- 不调用 powershell、不扫描 WMI、不弹任何窗口。
- pythonw.exe 运行（GUI 子系统无控制台）；子进程 CREATE_NO_WINDOW。
- 若 PID 已死：写 ALERT 并停止，绝不自作主张重复拉起（防空烧 + 防闪烁）。
"""
from __future__ import annotations

import ctypes
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(r"D:\华祺云师_考情卷库")
SCRIPT = ROOT / "_scripts" / "zj_clean_regenerate.py"
PROJECT = Path(r"E:\华祺云师AI")
BATCH_RUN = ROOT / "_reports" / "clean_regen" / "batch_run.json"
LOG = PROJECT / "_reports" / "clean_regen_full_run.log"
GUARD_LOG = PROJECT / "_reports" / "batch_guard.log"
PID_FILE = PROJECT / "_reports" / "batch_guard.pid"
ALERT = PROJECT / "_reports" / "batch_guard_ALERT.txt"
PY = sys.executable

CHECK_INTERVAL = 180       # 3 分钟平滑自检
CREATE_NEW_PROCESS_GROUP = 0x00000200
CREATE_NO_WINDOW = 0x08000000
STILL_ACTIVE = 259

kernel32 = ctypes.windll.kernel32
kernel32.OpenProcess.restype = ctypes.c_void_p
kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
kernel32.GetExitCodeProcess.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]


def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def log(msg: str):
    try:
        GUARD_LOG.parent.mkdir(parents=True, exist_ok=True)
        with GUARD_LOG.open("a", encoding="utf-8") as f:
            f.write(f"[{now()}] {msg}\n")
    except Exception:
        pass


def pid_alive(pid: int) -> bool:
    """用 OpenProcess+GetExitCodeProcess 判断 PID 是否还活着（纯 WinAPI，零窗口）。"""
    h = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not h:
        return False
    try:
        code = ctypes.c_ulong()
        kernel32.GetExitCodeProcess(ctypes.c_void_p(h), ctypes.byref(code))
        return code.value == STILL_ACTIVE
    finally:
        kernel32.CloseHandle(ctypes.c_void_p(h))


def read_pid() -> int | None:
    try:
        return int(PID_FILE.read_text(encoding="ascii").strip())
    except Exception:
        return None


def write_pid(pid: int):
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(pid), encoding="ascii")


def batch_done() -> bool:
    if not BATCH_RUN.exists():
        return False
    try:
        tail = LOG.read_text(encoding="utf-8", errors="replace")[-40000:]
        return "[DONE] 状态分布" in tail
    except Exception:
        return False


def launch() -> int | None:
    """静默拉起跑批并把 PID 写入锁文件。"""
    lf = LOG.open("a", encoding="utf-8")
    cmd = [PY, str(SCRIPT), "--all-grades", "--concurrency", os.getenv("REGEN_CONCURRENCY", "10")]
    kwargs = dict(
        cwd=str(PROJECT), stdin=subprocess.DEVNULL,
        stdout=lf, stderr=subprocess.STDOUT,
        creationflags=CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW,
        close_fds=True,
    )
    try:
        proc = subprocess.Popen(cmd, **kwargs)
        write_pid(proc.pid)
        # 等 3 秒确认没有立刻崩溃
        time.sleep(3)
        alive = proc.poll() is None
        log(f"LAUNCH pid={proc.pid} alive_after_3s={alive}")
        return proc.pid if alive else None
    except Exception as exc:
        log(f"LAUNCH_ERR {type(exc).__name__}: {exc}")
        return None
    finally:
        lf.close()


def main():
    # 启动即写自己的 PID，便于外部只读审计
    log(f"GUARD_START pid={os.getpid()} check={CHECK_INTERVAL}s mode=pid-lock silent=True")
    pid = read_pid()
    if pid is None or not pid_alive(pid):
        # 已有跑批在跑（19180）时由外部写入 PID；否则拉起新的
        log(f"NO_VALID_PID（记录={pid}），拉起新跑批")
        new = launch()
        if new is None:
            ALERT.write_text(
                f"[{now()}] 跑批进程启动后 3 秒内崩溃，已停止自动拉起。请人工排查。\n",
                encoding="utf-8")
            log("START_FAIL 写 ALERT 停手")
            return
    else:
        log(f"PID_LOCK_OK pid={pid} 存活，守护接管监控")

    while True:
        try:
            if ALERT.exists():
                log("ALERT_PRESENT 停止，等待人工")
                break
            if batch_done():
                log("BATCH_DONE 跑批完成，守护退出")
                break
            p = read_pid()
            if p and not pid_alive(p):
                # 跑批死了：只写 ALERT，不再重复拉起
                ALERT.write_text(
                    f"[{now()}] 跑批进程 pid={p} 已退出。为避免重复拉起空烧额度，"
                    f"守护已停止自动重启。请人工确认后由 user 手动续跑。\n",
                    encoding="utf-8")
                log(f"RUNNER_DIED pid={p} 写 ALERT 停手")
                break
            time.sleep(CHECK_INTERVAL)
        except Exception as exc:
            log(f"GUARD_ERR {type(exc).__name__}: {exc}")
            time.sleep(CHECK_INTERVAL)
    log("GUARD_STOP")


if __name__ == "__main__":
    main()
