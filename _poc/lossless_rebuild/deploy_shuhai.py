# -*- coding: utf-8 -*-
"""部署数海漫游排版战役：PDF 引擎 + 前端 dist + 范本静态页。生产为基底精准补丁。"""
import sys, io, os
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko
KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
c = paramiko.SSHClient(); c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect('106.54.29.9', username='ubuntu', key_filename=KEY, timeout=25)

def run(cmd, timeout=120):
    i, o, e = c.exec_command(cmd, timeout=timeout)
    out, err = o.read().decode('utf-8', 'replace'), e.read().decode('utf-8', 'replace')
    print(out.strip()[:500])
    if err.strip(): print('ERR:', err.strip()[:200])
    return out, err

# 1) 上传 PDF 引擎（先备份）
run('sudo cp /var/teacher-api/server/paperTools/handoutStudioPdf.js /var/teacher-api/server/paperTools/handoutStudioPdf.js.bak_shuhai && echo BACKUP_OK')
s = c.open_sftp()
s.put('E:/华祺云师AI/teacher-api/server/paperTools/handoutStudioPdf.js', '/home/ubuntu/_up_pdf_engine.js')
# 2) 前端 dist 打包上传
os.system('cd "E:/华祺云师AI" && tar -czf "_poc/lossless_rebuild/frontend_shuhai.tgz" -C dist .')
s.put('E:/华祺云师AI/_poc/lossless_rebuild/frontend_shuhai.tgz', '/home/ubuntu/_up_front_shuhai.tgz')
# 3) 范本 PDF + HTML 上传
s.put('E:/华祺云师AI/_poc/lossless_rebuild/out_shuhai/数海漫游排版范本.pdf', '/home/ubuntu/_up_model.pdf')
s.put('E:/华祺云师AI/_poc/lossless_rebuild/out_shuhai/shuhai_model.html', '/home/ubuntu/_up_model.html')
s.put('E:/华祺云师AI/_poc/lossless_rebuild/out_shuhai/aux_overlay.png', '/home/ubuntu/_up_aux.png')
s.close()

# 部署 PDF 引擎
run('sudo cp /home/ubuntu/_up_pdf_engine.js /var/teacher-api/server/paperTools/handoutStudioPdf.js && '
    'cd /var/teacher-api && sudo node --check server/paperTools/handoutStudioPdf.js && echo ENGINE_OK')

# 部署前端（保留旧 assets → 直接解压，dist 里 assets 覆盖）
run('sudo bash -c "cd /var/www/huqiyunshiai && rm -rf assets && tar -xzf /home/ubuntu/_up_front_shuhai.tgz -C . && echo FRONT_OK && ls assets | wc -l"')

# 范本静态页
run('sudo mkdir -p /var/www/huqiyunshiai/shuhai_demo && '
    'sudo cp /home/ubuntu/_up_model.pdf /var/www/huqiyunshiai/shuhai_demo/数海漫游排版范本.pdf && '
    'sudo cp /home/ubuntu/_up_model.html /var/www/huqiyunshiai/shuhai_demo/model.html && '
    'sudo cp /home/ubuntu/_up_aux.png /var/www/huqiyunshiai/shuhai_demo/aux_overlay.png && echo DEMO_OK')

# 重启 API
run('sudo pm2 restart teacher-api --update-env >/dev/null 2>&1; sleep 3; '
    'curl -s -o /dev/null -w "health=%{http_code}\\n" http://127.0.0.1:3001/api; '
    'curl -s -o /dev/null -w "site=%{http_code}\\n" https://huqiyunshiai.online/; '
    'curl -s -o /dev/null -w "demo_pdf=%{http_code}\\n" "https://huqiyunshiai.online/shuhai_demo/%E6%95%B0%E6%B5%B7%E6%BC%AB%E6%B8%B8%E6%8E%92%E7%89%88%E8%8C%83%E6%9C%AC.pdf"', timeout=60)
c.close()
print('DEPLOY_DONE')
