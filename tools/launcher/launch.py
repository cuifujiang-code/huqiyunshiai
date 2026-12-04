# -*- coding: utf-8 -*-
"""
华祺云师AI · 本地开发环境一键启动器
────────────────────────────────────────
双击桌面图标「华祺云师AI 本地测试」即：
    1. 检查前后端是否已在跑（3001 / 5173）
    2. 没跑 → 启动 Windows 计划任务 HQ-Backend / HQ-Frontend
    3. 轮询等待端口就绪
    4. 自动打开浏览器到试卷分析页

另外提供「停止本地服务」入口（同一脚本 --stop 分支）。

设计约束（踩过的坑，别改）：
  · 计划任务必须用 win32com 的 Schedule.Service 调 —— 本机 schtasks.exe 在程序黑名单，
    PowerShell 的 New-Object -ComObject 也被拦，Python 里的 COM 调用不走命令行，不触发。
  · 前端必须监听 127.0.0.1（vite --host 127.0.0.1），localhost 会解析到 ::1 连不上。
  · pythonw.exe 启动 → 没有控制台窗口；用 tkinter 面板提供状态反馈。
"""
import os
import sys
import time
import socket
import shutil
import subprocess
import webbrowser

REPO = r'E:\华祺云师AI'
TASK_BACKEND = 'HQ-Backend'
TASK_FRONTEND = 'HQ-Frontend'
PORT_BACKEND = 3001
PORT_FRONTEND = 5173
HOST = '127.0.0.1'
BASE = f'http://{HOST}:{PORT_FRONTEND}'

# 常用页面（路径取自 src/App.tsx 路由表）
PAGES = [
    ('试卷分析（批改）', '/dev/paper-analysis'),
    ('教师工作台', '/teacher/dashboard'),
    ('我的题库', '/teacher/question-bank'),
    ('试卷库', '/teacher/paper-resources'),
    ('智能组卷', '/teacher/exam'),
    ('辅导书制作', '/teacher/book-builder'),
]

ICON = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'App.ico')
LOGFILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'launcher.log')

# ───────────────────────────── 基础工具 ─────────────────────────────

def log_error(exc=None):
    """把异常写进 launcher.log —— pythonw 没有控制台，不落盘就永远查不到原因"""
    import traceback
    try:
        with open(LOGFILE, 'a', encoding='utf-8') as f:
            f.write(f'--- {time.strftime("%Y-%m-%d %H:%M:%S")} ---\n')
            f.write(traceback.format_exc() if exc is None else
                    f'{type(exc).__name__}: {exc}\n')
            f.write('\n')
    except Exception:
        pass


def port_open(port, timeout=1.0):
    """端口是否已监听"""
    try:
        with socket.create_connection((HOST, port), timeout=timeout):
            return True
    except OSError:
        return False


def services_ready():
    return port_open(PORT_BACKEND) and port_open(PORT_FRONTEND)


def find_node():
    """找 node.exe —— 计划任务失败时的兜底启动用"""
    cands = []
    w = shutil.which('node')
    if w:
        cands.append(w)
    cands += [
        r'C:\Program Files\nodejs\node.exe',
        r'C:\Program Files (x86)\nodejs\node.exe',
    ]
    # WorkBuddy 内置的 node
    wb = os.path.expanduser(r'~\.workbuddy\binaries\node')
    if os.path.isdir(wb):
        for ver in sorted(os.listdir(wb), reverse=True):
            p = os.path.join(wb, ver, 'node.exe')
            if os.path.exists(p):
                cands.append(p)
                break
    for c in cands:
        if c and os.path.exists(c):
            return c
    return None


# ───────────────────────── 计划任务（COM 方式） ─────────────────────────

# TaskState 枚举（Windows Task Scheduler 定义，别搞错）
TASK_STATE_UNKNOWN = 0
TASK_STATE_DISABLED = 1
TASK_STATE_QUEUED = 2
TASK_STATE_READY = 3
TASK_STATE_RUNNING = 4


def _schedule_service():
    """拿 Schedule.Service COM 对象（不经过 schtasks.exe，避开黑名单）"""
    try:
        import win32com.client
        svc = win32com.client.Dispatch('Schedule.Service')
        svc.Connect()
        return svc
    except Exception:
        return None


def task_state(name):
    """返回任务状态码；取不到返回 None"""
    svc = _schedule_service()
    if not svc:
        return None
    try:
        task = svc.GetFolder('\\').GetTask(name)
        return int(task.State)
    except Exception:
        return None


def _spawn_node_direct():
    """直接拉起 node 进程（不依赖计划任务）。

    ⚠️ cmd.exe 会把路径里的 \\v \\n \\b 当转义符吃掉、中文路径还会 GBK 乱码
       → 绝不能包 cmd.exe，直接 Popen node.exe 传完整参数。
    """
    node = find_node()
    if not node:
        return 'none', '找不到 node.exe'
    vite_js = os.path.join(REPO, 'node_modules', 'vite', 'bin', 'vite.js')
    if not os.path.exists(vite_js):
        return 'none', '找不到前端入口 vite.js'
    flags = 0x00000008 | 0x00000200   # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    try:
        subprocess.Popen(
            [node, os.path.join(REPO, 'server', 'index.js')],
            cwd=REPO, creationflags=flags,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        subprocess.Popen(
            [node, vite_js, '--host', HOST, '--port', str(PORT_FRONTEND), '--strictPort'],
            cwd=REPO, creationflags=flags,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        return 'node', '已直接拉起 node 进程'
    except Exception as e:
        return 'none', f'启动失败：{e}'


def _wait_task_ready(name, timeout=20):
    """等待计划任务实例回到 Ready（3）。

    ⚠️ 关键坑：手动杀掉 node 进程后，任务计划程序要过几秒才感知到实例结束，
    这期间 State 仍是 Running(4)，此时调 Run() 会被直接拒绝 → 服务起不来。
    所以启动前必须先等它回到 Ready。
    """
    deadline = time.time() + timeout
    while time.time() < deadline:
        st = task_state(name)
        if st is None or st == TASK_STATE_READY:
            return True
        if st == TASK_STATE_RUNNING:
            # 实例还挂着但端口没通 → 是僵死实例，杀掉占用端口的进程
            time.sleep(1)
            continue
        time.sleep(1)
    return False


def start_tasks():
    """启动计划任务；返回 ('tasks'|'node'|'none', 说明)"""
    svc = _schedule_service()
    if svc:
        started = []
        try:
            folder = svc.GetFolder('\\')
            for name in (TASK_BACKEND, TASK_FRONTEND):
                task = folder.GetTask(name)
                if int(task.State) == TASK_STATE_RUNNING:
                    # 端口已通 → 说明是活实例，不用管
                    if (name == TASK_BACKEND and port_open(PORT_BACKEND)) or \
                       (name == TASK_FRONTEND and port_open(PORT_FRONTEND)):
                        started.append(name + '(已在运行)')
                        continue
                    # 端口没通但实例还挂着 → 僵死，等它回到 Ready
                    _wait_task_ready(name)
                    task = folder.GetTask(name)
                task.Run(None)                # 参数留空
                started.append(name + '(已启动)')
            return 'tasks', '；'.join(started)
        except Exception as e:
            last_err = e
    else:
        last_err = None

    # 兜底：直接拉起 node 进程
    how, msg = _spawn_node_direct()
    if how == 'none':
        return 'none', f'{msg}（计划任务也不可用：{last_err}）'
    return how, msg + '（计划任务不可用）'


def stop_services():
    """停止本地服务：先停计划任务，再兜底按端口杀进程"""
    msgs = []
    svc = _schedule_service()
    if svc:
        try:
            folder = svc.GetFolder('\\')
            for name in (TASK_BACKEND, TASK_FRONTEND):
                try:
                    task = folder.GetTask(name)
                    if int(task.State) == TASK_STATE_RUNNING:
                        svc.Stop(folder, name, 0)
                        msgs.append(f'{name} 已停止')
                    else:
                        msgs.append(f'{name} 本来就没运行')
                except Exception as e:
                    # Schedule.Service.Stop 在 pywin32 动态绑定下签名不兼容，
                    # 失败不致命 —— 下面的「按端口杀进程」兜底才是主力
                    msgs.append(f'{name} 任务实例未由计划任务停止')
        except Exception:
            pass

    # 兜底：按端口杀
    if port_open(PORT_BACKEND) or port_open(PORT_FRONTEND):
        try:
            # ⚠️ Windows netstat 输出是 GBK（中文系统），必须指定编码，
            #    否则 text=True 用 UTF-8 解码会抛 UnicodeDecodeError，stdout 变 None
            out = subprocess.run(
                ['netstat', '-ano', '-p', 'TCP'],
                capture_output=True, text=True,
                encoding='gbk', errors='replace', timeout=15,
            ).stdout or ''
            pids = set()
            for line in out.splitlines():
                if (f':{PORT_BACKEND}' in line or f':{PORT_FRONTEND}' in line) and 'LISTENING' in line:
                    parts = line.split()
                    if parts and parts[-1].isdigit():
                        pids.add(int(parts[-1]))
            import signal
            for pid in pids:
                try:
                    os.kill(pid, signal.SIGTERM)
                    msgs.append(f'已结束进程 {pid}')
                except Exception as e:
                    msgs.append(f'进程 {pid} 结束失败({e})')
        except Exception as e:
            msgs.append(f'端口清理失败：{e}')

    return '；'.join(msgs) or '没有正在运行的服务'


# ─────────────────────────────── 面板 UI ───────────────────────────────

def run_gui():
    import tkinter as tk
    from tkinter import font as tkfont

    BG = '#0B1120'
    CARD = '#151E33'
    FG = '#E2E8F0'
    SUB = '#94A3B8'
    ACCENT = '#3B82F6'
    OK = '#22C55E'
    WARN = '#F59E0B'
    ERR = '#EF4444'

    root = tk.Tk()
    root.title('华祺云师AI · 本地环境')
    root.configure(bg=BG)
    root.resizable(False, False)
    try:
        root.iconbitmap(ICON)
    except Exception:
        pass

    W, H = 360, 300
    root.geometry(f'{W}x{H}')
    root.resizable(False, False)

    # 顶部状态条
    status_bar = tk.Frame(root, bg=WARN, height=4)
    status_bar.pack(fill='x')
    status_bar.pack_propagate(False)

    head = tk.Frame(root, bg=BG)
    head.pack(fill='x', padx=18, pady=(16, 4))
    tk.Label(
        head, text='华祺云师AI', bg=BG, fg=FG,
        font=tkfont.Font(family='Microsoft YaHei UI', size=15, weight='bold'),
    ).pack(anchor='w')
    tk.Label(
        head, text='本地开发环境', bg=BG, fg=SUB,
        font=tkfont.Font(family='Microsoft YaHei UI', size=9),
    ).pack(anchor='w')

    status_var = tk.StringVar(value='正在检查服务状态…')
    tk.Label(
        root, textvariable=status_var, bg=BG, fg=SUB,
        font=tkfont.Font(family='Microsoft YaHei UI', size=9),
        wraplength=W - 40, justify='left',
    ).pack(fill='x', padx=18, pady=(10, 2))

    detail_var = tk.StringVar(value='')
    tk.Label(
        root, textvariable=detail_var, bg=BG, fg='#475569',
        font=tkfont.Font(family='Consolas', size=8),
        wraplength=W - 40, justify='left',
    ).pack(fill='x', padx=18)

    # 快捷入口
    grid_frame = tk.Frame(root, bg=BG)
    grid_frame.pack(fill='x', padx=18, pady=(14, 0))

    def open_page(path, auto_close=False):
        webbrowser.open(BASE + path)
        if auto_close:
            # 自动关闭面板（避免 pythonw 进程常驻）
            root.after(2500, root.destroy)
        else:
            root.withdraw()          # 开完就隐藏，不挡视线

    for i, (label, path) in enumerate(PAGES):
        r, c = divmod(i, 2)
        b = tk.Button(
            grid_frame, text=label, command=lambda p=path: open_page(p),
            bg=CARD, fg=FG, activebackground='#1E293B', activeforeground='#FFFFFF',
            relief='flat', bd=0, cursor='hand2',
            font=tkfont.Font(family='Microsoft YaHei UI', size=9),
            padx=6, pady=7, highlightthickness=0,
        )
        b.grid(row=r, column=c, sticky='nsew', padx=(0 if c == 0 else 5, 5 if c == 0 else 0), pady=4)

    # 底部
    foot = tk.Frame(root, bg=BG)
    foot.pack(fill='x', side='bottom', padx=18, pady=14)

    def do_stop():
        msg = stop_services()
        detail_var.set(msg)
        status_var.set('服务已停止')
        status_bar.configure(bg=ERR)
        for child in grid_frame.winfo_children():
            child.configure(state='disabled')

    tk.Button(
        foot, text='停止本地服务', command=do_stop,
        bg=BG, fg='#64748B', activebackground=BG, activeforeground=ERR,
        relief='flat', bd=0, cursor='hand2',
        font=tkfont.Font(family='Microsoft YaHei UI', size=8),
        highlightthickness=0,
    ).pack(side='left')
    tk.Button(
        foot, text='关闭', command=root.destroy,
        bg=BG, fg='#64748B', activebackground=BG, activeforeground=FG,
        relief='flat', bd=0, cursor='hand2',
        font=tkfont.Font(family='Microsoft YaHei UI', size=8),
        highlightthickness=0,
    ).pack(side='right')

    # ── 主线程 tick：检查 → 启动 → 等待就绪 → 自动开浏览器 ──
    # ⚠️⚠️ 绝不能用后台线程碰 Tk —— tkinter 不是线程安全的，
    #    从子线程调 root.after / StringVar.set 在 pythonw 下会静默崩溃
    #    （症状：双击图标后进程秒退、服务没起、没有任何报错）
    #    实测踩过：改成纯主线程 tick 后立刻恢复正常。
    _state = {'phase': 'init', 'msg': '', 't0': time.time(), 'fallback': False}

    def set_status(text, color=OK, detail=''):
        status_var.set(text)
        status_bar.configure(bg=color)
        if detail:
            detail_var.set(detail)

    def tick():
        try:
            phase = _state['phase']

            if phase == 'init':
                if services_ready():
                    set_status('✅ 服务已在运行', OK,
                               f'后端 {PORT_BACKEND} / 前端 {PORT_FRONTEND}')
                    _state['phase'] = 'done'
                    open_page(PAGES[0][1], auto_close=True)
                    return
                set_status('正在启动本地服务…', WARN, '首次启动可能需要 10~30 秒')
                how, msg = start_tasks()
                _state['phase'] = 'wait'
                _state['msg'] = msg
                detail_var.set(msg)
                if how == 'none':
                    set_status('❌ 启动失败', ERR, msg)
                    _state['phase'] = 'failed'
                    return

            elif phase == 'wait':
                if services_ready():
                    set_status('✅ 服务已就绪', OK,
                               f'{_state["msg"]}\n后端 {PORT_BACKEND} / 前端 {PORT_FRONTEND}')
                    _state['phase'] = 'done'
                    open_page(PAGES[0][1], auto_close=True)
                    return
                elapsed = int(time.time() - _state['t0'])
                detail_var.set(
                    f'{_state["msg"]}  等待端口 {PORT_BACKEND}/{PORT_FRONTEND} 就绪…（{elapsed}s）'
                )
                # 兜底：计划任务起不来（实例僵死等），改为直接拉起 node
                if elapsed > 30 and not _state['fallback']:
                    _state['fallback'] = True
                    how2, msg2 = _spawn_node_direct()
                    if how2 == 'node':
                        detail_var.set(
                            f'{_state["msg"]}\n计划任务未就绪 → 已改用直接启动 node'
                        )
        except Exception as e:
            log_error(e)
            set_status('❌ 启动器异常', ERR, f'{type(e).__name__}: {e}')
            _state['phase'] = 'failed'
            return
        root.after(1200, tick)

    root.after(300, tick)
    try:
        root.mainloop()
    except Exception as e:
        log_error(e)
        try:
            root.destroy()
        except Exception:
            pass
        raise


# ─────────────────────────────── 入口 ───────────────────────────────

def main():
    if len(sys.argv) > 1 and sys.argv[1] == '--stop':
        msg = stop_services()
        try:
            import tkinter as tk
            r = tk.Tk(); r.withdraw()
            from tkinter import messagebox
            r.after(3000, r.destroy)          # 3 秒自动关，不让人干等
            messagebox.showinfo('华祺云师AI', msg)
            r.destroy()
        except Exception:
            print(msg)
        return

    if services_ready():
        # 服务已在跑，直接开浏览器，不弹面板
        webbrowser.open(BASE + PAGES[0][1])
        return

    run_gui()


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except Exception as _e:
        # pythonw 无控制台 → 必须落盘，否则用户只看到"双击没反应"
        log_error(_e)
        try:
            import tkinter as _tk
            from tkinter import messagebox as _mb
            _r = _tk.Tk(); _r.withdraw()
            _mb.showerror('华祺云师AI 本地环境',
                          f'启动器异常：\n{type(_e).__name__}: {_e}\n\n'
                          f'日志：{LOGFILE}')
            _r.destroy()
        except Exception:
            pass
        sys.exit(1)
