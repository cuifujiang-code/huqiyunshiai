# -*- coding: utf-8 -*-
"""部署无损解析战役到生产服务器（生产为基底 + 精准补丁，不动 server.js 其它路由）。"""
import sys, io, os, stat
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko

KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
HOST, USER = '106.54.29.9', 'ubuntu'
LOCAL = r'E:\华祺云师AI'
REMOTE_API = '/var/teacher-api'

client = paramiko.SSHClient()
client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
client.connect(HOST, username=USER, key_filename=KEY, timeout=25)
sftp = client.open_sftp()

def run(cmd, timeout=90):
    i, o, e = client.exec_command(cmd, timeout=timeout)
    out = o.read().decode('utf-8', 'replace'); err = e.read().decode('utf-8', 'replace')
    return out, err

def ensure_remote_dir(d):
    run(f'sudo mkdir -p {d}')

def upload(local, remote):
    run(f'sudo mkdir -p {os.path.dirname(remote)}')
    # 先传到家目录临时名（sftp 无 sudo 写权限）
    tmp = '/home/ubuntu/_up_' + os.path.basename(local)
    sftp.put(local, tmp)
    run(f'sudo cp {tmp} {remote} && sudo rm -f {tmp}')
    print(f'UP {os.path.basename(local)} -> {remote}')

def upload_tree(local_root, remote_root):
    for dp, dns, fns in os.walk(local_root):
        dns[:] = [d for d in dns if d != '__pycache__']
        rel = os.path.relpath(dp, local_root)
        rd = remote_root if rel == '.' else remote_root + '/' + rel.replace('\\', '/')
        run(f'sudo mkdir -p {rd}')
        for fn in fns:
            if fn.endswith(('.pyc',)):
                continue
            upload(os.path.join(dp, fn), rd + '/' + fn)

print('=== 0. 备份生产现状 ===')
BAK = f'/home/ubuntu/_bak_lossless_{os.environ.get("BAK_TAG","20261202b")}'
run(f'rm -rf {BAK} && mkdir -p {BAK}')
run(f'sudo cp -r {REMOTE_API}/server/teacher/textbook {BAK}/textbook 2>/dev/null || true')
print('backup ->', BAK)

print('=== 1. 上传 Python 无损引擎整包 ===')
ENGINE_LOCAL = os.path.join(LOCAL, '_poc/lossless_rebuild')
upload(os.path.join(ENGINE_LOCAL, 'lossless_engine.py'), f'{REMOTE_API}/lossless_rebuild/lossless_engine.py')
upload_tree(os.path.join(ENGINE_LOCAL, 'formula_service'), f'{REMOTE_API}/lossless_rebuild/formula_service')

print('=== 2. 上传 5 个修改的 JS 文件 ===')
for rel in [
    'server/teacher/textbook/losslessDocxParser.js',
    'server/teacher/textbook/textbookPipeline.js',
    'server/teacher/textbook/docToMarkdown.js',
    'server/teacher/textbook/docxToMarkdown.js',
    'server/teacher/textbook/structureWithAI.js',
]:
    upload(os.path.join(LOCAL, 'teacher-api', rel.replace('/', '\\')), f'{REMOTE_API}/{rel}')

print('=== 3. 语法校验 ===')
out, err = run(f'cd {REMOTE_API} && for f in server/teacher/textbook/losslessDocxParser.js server/teacher/textbook/textbookPipeline.js server/teacher/textbook/docToMarkdown.js server/teacher/textbook/docxToMarkdown.js server/teacher/textbook/structureWithAI.js; do node --check \$f || exit 1; done && echo SYNTAX_OK')
print(out.strip(), err.strip()[:400])

print('=== 4. Python 引擎可用性校验 ===')
out, err = run(f"cd {REMOTE_API}/lossless_rebuild && /usr/bin/python3 -c 'import sys;sys.path.insert(0,\"formula_service\");from formula_latex import extract_latex_map;print(\"PY_ENGINE_OK\")'")
print(out.strip(), err.strip()[:400])

print('=== 5. 重启 ===')
out, err = run('sudo pm2 restart teacher-api && sleep 3 && curl -s -o /dev/null -w "health=%{http_code}\\n" http://127.0.0.1:3001/')
print(out.strip(), err.strip()[:300])

sftp.close(); client.close()
print('DONE')
