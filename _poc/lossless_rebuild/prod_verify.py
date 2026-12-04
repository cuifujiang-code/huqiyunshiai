# -*- coding: utf-8 -*-
"""线上真机验证：语法校验 + 服务器端直接跑无损引擎解析原稿。"""
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko
KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
c = paramiko.SSHClient(); c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect('106.54.29.9', username='ubuntu', key_filename=KEY, timeout=25)
def run(cmd, timeout=180):
    i,o,e = c.exec_command(cmd, timeout=timeout)
    return o.read().decode('utf-8','replace'), e.read().decode('utf-8','replace')

# 1. 语法校验（用显式列文件，避开变量转义）
files = ' '.join([
    'server/teacher/textbook/losslessDocxParser.js',
    'server/teacher/textbook/textbookPipeline.js',
    'server/teacher/textbook/docToMarkdown.js',
    'server/teacher/textbook/docxToMarkdown.js',
    'server/teacher/textbook/structureWithAI.js',
])
out, err = run(f'cd /var/teacher-api && node --check {files} && echo SYNTAX_ALL_OK')
print('=== 语法 ==='); print((out+err).strip()[:600])

# 2. 上传原稿到服务器临时路径
sftp = c.open_sftp()
src = r'F:\崔福江\2027届高考复习讲义\立体几何中档及培优.docx'
sftp.put(src, '/home/ubuntu/_verify_source.docx')
sftp.close()
run('sudo cp /home/ubuntu/_verify_source.docx /var/teacher-api/lossless_rebuild/_verify_source.docx')

# 3. 服务器端跑引擎
cmd = """cd /var/teacher-api/lossless_rebuild && echo '{"command":"parse","docx_path":"/var/teacher-api/lossless_rebuild/_verify_source.docx","include_images":true}' | /usr/bin/python3 lossless_engine.py > /tmp/lossless_verify.json 2>/tmp/lossless_verify.err && /usr/bin/python3 -c "
import json
d=json.load(open('/tmp/lossless_verify.json'))
print('OK:',d.get('ok'))
print('STATS:',json.dumps(d.get('stats',{}),ensure_ascii=False))
print('NODES:',len(d.get('tiptap',{}).get('content',[])))
print('ASSETS:',len(d.get('assets',{})))
" """
out, err = run(cmd)
print('=== 线上引擎解析 ==='); print(out.strip()[:1200]); print('ERR:', err.strip()[:400])

# 4. 检查引擎 == 本地一致性（抽样公式）
cmd2 = """cd /var/teacher-api/lossless_rebuild && /usr/bin/python3 -c "
import json
d=json.load(open('/tmp/lossless_verify.json'))
t=d['tiptap']
# 找第一道例题
ex=[n for n in t['content'] if n.get('type')=='exampleContainer'][0]
text=''
for c in ex['content']:
    if c.get('type')=='paragraph':
        for x in c.get('content',[]):
            text += x.get('text','') if x.get('type')=='text' else x.get('attrs',{}).get('latex','')
print('FIRST_EX:',text[:260])
" """
out, err = run(cmd2)
print('=== 首道例题还原 ==='); print(out.strip()[:600])

c.close()
