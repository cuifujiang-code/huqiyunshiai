# -*- coding: utf-8 -*-
"""把线上已跑通的 MTEF 公式管线整包拉回本地 lossless_rebuild/formula_service/。"""
import sys, io, os, stat
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko

KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
HOST = '106.54.29.9'
USER = 'ubuntu'
LOCAL = r'E:\华祺云师AI\_poc\lossless_rebuild\formula_service'
os.makedirs(LOCAL, exist_ok=True)

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username=USER, key_filename=KEY, timeout=20)
sftp = client.open_sftp()

REMOTE = '/var/teacher-api/_formula'

def pull_dir(remote_dir, local_dir):
    os.makedirs(local_dir, exist_ok=True)
    for item in sftp.listdir_attr(remote_dir):
        rp = remote_dir + '/' + item.filename
        lp = os.path.join(local_dir, item.filename)
        if stat.S_ISDIR(item.st_mode):
            if item.filename in ('__pycache__',):
                continue
            pull_dir(rp, lp)
        elif stat.S_ISREG(item.st_mode):
            sftp.get(rp, lp)
            print(f'GET {rp} -> {lp} ({item.st_size}B)')

pull_dir(REMOTE, LOCAL)
sftp.close()
client.close()
print('DONE')
