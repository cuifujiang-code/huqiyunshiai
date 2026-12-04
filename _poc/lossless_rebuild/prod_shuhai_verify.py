# -*- coding: utf-8 -*-
"""线上真机验证：生产环境端到端调用 CV 工具 + handoutStudioPdf 生成数海漫游范本。"""
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko
KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
c = paramiko.SSHClient(); c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect('106.54.29.9', username='ubuntu', key_filename=KEY, timeout=25)

def run(cmd, timeout=180):
    i, o, e = c.exec_command(cmd, timeout=timeout)
    return o.read().decode('utf-8','replace'), e.read().decode('utf-8','replace')

# 上传验证 JS
s = c.open_sftp()
s.put('E:/华祺云师AI/_poc/lossless_rebuild/_prod_shuhai_verify.mjs', '/home/ubuntu/_prod_shuhai_verify.mjs')
s.close()

# 确保底图存在（deploy 时上传的 aux_overlay.png 复用为 CV 输入）
run('sudo mkdir -p /var/teacher-api/_samples && sudo cp /home/ubuntu/_up_aux.png /var/teacher-api/_samples/prism_clean.png')

# 以 root 运行（生产 PM2 环境），加载 env 保证 PUPPETEER/CV_PYTHON 生效
cmd = ('sudo bash -c "cd /var/teacher-api && set -a && . ./.env.local && set +a && '
       'cp /home/ubuntu/_prod_shuhai_verify.mjs ./_prod_shuhai_verify.mjs && '
       'node ./_prod_shuhai_verify.mjs" 2>&1')
out, err = run(cmd, timeout=180)
print(out.strip()[:1500])
if err.strip(): print('ERR:', err.strip()[:400])

o, e = run('ls -la /tmp/shuhai_prod_verify.pdf 2>&1 | head -2')
print(o.strip())
c.close()
