# -*- coding: utf-8 -*-
"""通过 paramiko 连线上，探测 8801 公式服务与 formula_latex.py。"""
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko

KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
HOST = '106.54.29.9'
USER = 'ubuntu'

def run(cmd, timeout=60):
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(HOST, username=USER, key_filename=KEY, timeout=20)
    stdin, stdout, stderr = client.exec_command(cmd, timeout=timeout)
    out = stdout.read().decode('utf-8', errors='replace')
    err = stderr.read().decode('utf-8', errors='replace')
    client.close()
    return out, err

cmd = r"""
echo '=== 8801 服务 ==='
curl -s -m 5 -o /dev/null -w '8801_root=%{http_code}\n' http://127.0.0.1:8801/ || echo '8801 root fail'
echo '=== formula_latex.py ==='
ls -la /var/teacher-api/_formula/ 2>&1 | head -20
echo '=== pm2 ==='
pm2 list 2>/dev/null | grep -iE 'formula|latex' || echo 'no formula pm2'
echo '=== 进程 ==='
ps -ef | grep -iE 'formula_latex|8801' | grep -v grep | head -10
"""
out, err = run(cmd)
print(out)
if err.strip():
    print('STDERR:', err[:2000])
