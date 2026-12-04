# -*- coding: utf-8 -*-
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko
KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
c = paramiko.SSHClient(); c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect('106.54.29.9', username='ubuntu', key_filename=KEY, timeout=25)

remote_py = r'''
import re, html
x = open('/tmp/_docx_check/word/document.xml', encoding='utf-8').read()
texts = html.unescape(''.join(re.findall(r'<w:t[^>]*>([^<]*)</w:t>', x)))
print('OMML_oMath:', len(re.findall(r'<m:oMath', x)))
print('backslash_count:', texts.count(chr(92)))
print('underscore_brace:', texts.count('_{'))
print('formula_placeholder:', texts.count('【公式'))
print('sqrt_token:', texts.count('sqrt'))
print('text_head:', texts[:500])
'''
# 写远端脚本
sftp = c.open_sftp()
with sftp.file('/home/ubuntu/_check_formula.py', 'w') as f:
    f.write(remote_py)
sftp.close()
i, o, e = c.exec_command('sudo cp /home/ubuntu/_check_formula.py /tmp/_check_formula.py && /usr/bin/python3 /tmp/_check_formula.py', timeout=60)
print(o.read().decode('utf-8', 'replace')[:1500])
print('ERR:', e.read().decode('utf-8', 'replace')[:300])
c.close()
