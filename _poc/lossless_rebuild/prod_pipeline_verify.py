# -*- coding: utf-8 -*-
"""线上完整 pipeline 真机验证：直接调 runTextbookPipeline 跑原稿（含DB+导出）。"""
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko
KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
c = paramiko.SSHClient(); c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect('106.54.29.9', username='ubuntu', key_filename=KEY, timeout=25)
def run(cmd, timeout=300):
    i,o,e = c.exec_command(cmd, timeout=timeout)
    return o.read().decode('utf-8','replace'), e.read().decode('utf-8','replace')

script = r'''cd /var/teacher-api && sudo -u root node --input-type=module -e "
import { runTextbookPipeline } from './server/teacher/textbook/textbookPipeline.js'
import fs from 'node:fs'
const buf = fs.readFileSync('/var/teacher-api/lossless_rebuild/_verify_source.docx')
const taskId = 'lossless_verify_' + Date.now()
const t0 = Date.now()
process.env.TEXTBOOK_STORAGE_ROOT = '/var/teacher-api/storage/textbook'
try {
  const r = await runTextbookPipeline({
    taskId, teacherId: 'verify_teacher', fileName: '立体几何中档及培优.docx',
    sourceType: 'docx', fileBuffer: buf, rawText: '', withExerciseAnswers: false,
  }, (p) => console.log('PROGRESS', p.stage, p.progress, p.message))
  console.log('RESULT', JSON.stringify({ ms: Date.now()-t0, taskId, examples: r.examples, chapters: r.chapters, exercises: r.exercises, debug: r.debug }))
} catch(e) { console.log('PIPELINE_FAIL', e.message); process.exit(1) }
" 2>&1'''
out, err = run(script)
print(out.strip()[:3000])
if err.strip(): print('ERR:', err.strip()[:600])
c.close()
