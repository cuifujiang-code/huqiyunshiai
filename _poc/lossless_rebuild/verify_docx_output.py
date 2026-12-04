# -*- coding: utf-8 -*-
"""验证线上导出的 Word：原生 OMML 公式数 + 图片数 + 例题文本。"""
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko
KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
c = paramiko.SSHClient(); c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect('106.54.29.9', username='ubuntu', key_filename=KEY, timeout=25)
def run(cmd, timeout=60):
    i,o,e = c.exec_command(cmd, timeout=timeout)
    return o.read().decode('utf-8','replace'), e.read().decode('utf-8','replace')

# 找最新导出的 docx
out, _ = run("ls -t /var/teacher-api/storage/textbook/docx/*lossless_verify*.docx 2>/dev/null | head -1")
docx = out.strip()
print('导出文件:', docx)
if not docx:
    print('未找到导出文件'); c.close(); sys.exit(0)

cmd = f'''cd /tmp && rm -rf _docx_check && mkdir _docx_check && cd _docx_check && unzip -oq "{docx}" && /usr/bin/python3 -c "
import re
x=open('word/document.xml',encoding='utf-8').read()
print('OMML公式数:',len(re.findall(r'<m:oMath',x)))
print('图片数:',len(re.findall(r'<a:blip',x)))
print('例题文本数:',len(re.findall(r'例[0-9]+',x)))
print('正文字符数:',len(re.findall(r'<w:t[^>]*>',x)))
print('文档字节:',len(x))
"'''
out, err = run(cmd)
print(out.strip())
if err.strip(): print('ERR:', err.strip()[:300])

# 对比：旧管线导出（如果有 history docx）
out, _ = run("ls /var/teacher-api/storage/textbook/docx/ 2>/dev/null | grep -v lossless | tail -3")
print('\n历史导出文件:', out.strip()[:300])
c.close()
