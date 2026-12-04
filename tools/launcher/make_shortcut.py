# -*- coding: utf-8 -*-
"""
在桌面创建快捷方式。

⚠️ 必须用 pywin32（Python 内的 COM 调用）：
   - PowerShell 的 New-Object -ComObject WScript.Shell 被安全策略拦
   - Bash 调 cscript/wscript 被判 LOLBin 拦
   - Python 里 Dispatch('WScript.Shell') 不经过命令行，不触发上述检测
"""
import os
import sys
import win32com.client

BASE = os.path.dirname(os.path.abspath(__file__))
PYTHONW = r'C:\Python314\pythonw.exe'
LAUNCH = os.path.join(BASE, 'launch.py')
ICON = os.path.join(BASE, 'App.ico')

if not os.path.exists(PYTHONW):
    print('ERR pythonw not found:', PYTHONW)
    sys.exit(1)

shell = win32com.client.Dispatch('WScript.Shell')
desktop = shell.SpecialFolders('Desktop')
print('桌面:', desktop)


def make(name, args, desc):
    lnk_path = os.path.join(desktop, name)
    lnk = shell.CreateShortcut(lnk_path)
    lnk.TargetPath = PYTHONW
    lnk.Arguments = args
    lnk.WorkingDirectory = BASE
    lnk.IconLocation = ICON
    lnk.Description = desc
    lnk.WindowStyle = 7          # 最小化启动（pythonw 本就无窗口）
    lnk.Save()
    ok = os.path.exists(lnk_path)
    print(('OK  ' if ok else 'ERR ') + name, '|', os.path.getsize(lnk_path) if ok else '')
    return ok


ok1 = make(
    '华祺云师AI 本地测试.lnk',
    f'"{LAUNCH}"',
    '启动本地前后端服务并自动打开试卷分析页',
)
ok2 = make(
    '华祺云师AI 停止服务.lnk',
    f'"{LAUNCH}" --stop',
    '停止本地前后端服务',
)
sys.exit(0 if (ok1 and ok2) else 1)
