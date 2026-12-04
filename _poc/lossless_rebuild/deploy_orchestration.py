# -*- coding: utf-8 -*-
"""多智能体调度中枢 · 生产部署（生产为基底 + 精准补丁，绝不整包覆盖 server.js）"""
import os, sys, io, json
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
import paramiko

HOST, USER = '106.54.29.9', 'ubuntu'
KEY = r'D:\360安全浏览器下载\huaqiyunshiai.pem'
LOC = r'E:\华祺云师AI'
HERE = r'E:\华祺云师AI\_poc\lossless_rebuild'
DOCX = r'F:\崔福江\2027届高考复习讲义\立体几何中档及培优.docx'

# ── 1. 以生产 server.js 为基底打补丁 ──────────────────────────────
src = open(os.path.join(HERE, 'prod_server_current.js'), encoding='utf-8').read()
tasks_branch = r'''    // ── 多智能体异步任务中枢：前台只受理，Worker 在后台并发执行 ──
    if (seg === 'tasks' || seg.startsWith('tasks/')) {
      const tasksMod = await import('./server/agent/agentTaskStore.js')
      const sub = seg.startsWith('tasks/') ? seg.slice('tasks/'.length) : ''
      if (!sub && req.method === 'POST') {
        const taskType = String(req.body?.task_type || req.body?.taskType || '')
        if (!taskType) return res.status(400).json({ success: false, message: '缺少 task_type' })
        const task = await tasksMod.createTask({
          ownerId: userId, taskType, params: req.body?.params || {}, traceId: `api_${Date.now()}`,
        })
        return res.status(202).json({
          success: true, taskId: task.taskId, status: task.status,
          message: '任务已下发给对应部门', pollUrl: `/api/agent/tasks/${task.taskId}`,
        })
      }
      if (!sub && req.method === 'GET') {
        const items = await tasksMod.listTasks(userId, { limit: req.query?.limit, status: req.query?.status })
        return res.status(200).json({ success: true, count: items.length, items })
      }
      if (sub && req.method === 'GET') {
        const task = await tasksMod.getTask(userId, sub)
        if (!task) return res.status(404).json({ success: false, message: '任务不存在' })
        return res.status(200).json({ success: true, task })
      }
      return res.status(405).json({ success: false, message: '该任务接口仅支持 GET / POST' })
    }

'''
anchor = "    if (seg !== 'run' && seg !== 'run-stream') {"
assert anchor in src, '找不到 Agent 路由锚点'
if 'seg === \'tasks\'' not in src:
    src = src.replace(anchor, tasks_branch + anchor, 1)
src = src.replace(r'/^[\w-]+\.(pdf|png|jsonl|zip|ggb|html)$/i',
                  r'/^[\w-]+\.(pdf|png|jsonl|json|zip|ggb|html)$/i')
src = src.replace("""                : ext === 'html' ? 'text/html; charset=utf-8'
                  : 'application/jsonl'""",
                  """                : ext === 'html' ? 'text/html; charset=utf-8'
                  : ext === 'json' ? 'application/json; charset=utf-8'
                    : 'application/jsonl'""")
patched = os.path.join(HERE, '_prod_server_orchestration.js')
open(patched, 'w', encoding='utf-8').write(src)
print('production server.js patched locally, lines =', len(src.splitlines()))

# ── 2. 上传清单 ──────────────────────────────────────────────────
uploads = [
    (os.path.join(LOC, 'teacher-api/migrations/065_agent_tasks.sql'), '/home/ubuntu/_up_065.sql', '/var/teacher-api/migrations/065_agent_tasks.sql'),
    (os.path.join(LOC, 'teacher-api/server/agent/agentTaskStore.js'), '/home/ubuntu/_up_taskstore.js', '/var/teacher-api/server/agent/agentTaskStore.js'),
    (os.path.join(LOC, 'teacher-api/server/agent/qualityGate.js'), '/home/ubuntu/_up_gate.js', '/var/teacher-api/server/agent/qualityGate.js'),
    (os.path.join(LOC, 'teacher-api/server/agent/agentWorker.js'), '/home/ubuntu/_up_worker.js', '/var/teacher-api/server/agent/agentWorker.js'),
    (os.path.join(LOC, 'teacher-api/server/agent/agentWorkerBoot.js'), '/home/ubuntu/_up_workerboot.js', '/var/teacher-api/server/agent/agentWorkerBoot.js'),
    (os.path.join(LOC, 'teacher-api/server/agent/toolRegistry.js'), '/home/ubuntu/_up_registry.js', '/var/teacher-api/server/agent/toolRegistry.js'),
    (os.path.join(LOC, 'teacher-api/server/agent/AgentRouter.js'), '/home/ubuntu/_up_router.js', '/var/teacher-api/server/agent/AgentRouter.js'),
    (os.path.join(LOC, 'teacher-api/server/teacher/textbook/losslessDocxParser.js'), '/home/ubuntu/_up_parser2.js', '/var/teacher-api/server/teacher/textbook/losslessDocxParser.js'),
    (patched, '/home/ubuntu/_up_server2.js', '/var/teacher-api/server.js'),
    (os.path.join(HERE, 'lossless_engine.py'), '/home/ubuntu/_up_engine2.py', '/var/teacher-api/lossless_rebuild/lossless_engine.py'),
    (DOCX, '/home/ubuntu/_up_sample.docx', '/var/teacher-api/_samples/立体几何中档及培优.docx'),
]

c = paramiko.SSHClient()
c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
c.connect(HOST, username=USER, key_filename=KEY, timeout=30)
s = c.open_sftp()
for local, tmp, target in uploads:
    assert os.path.exists(local), '缺少本地文件: ' + local
    s.put(local, tmp)
s.close()

def run(cmd, timeout=90):
    i, o, e = c.exec_command(cmd, timeout=timeout)
    out, err = o.read().decode('utf-8', 'replace'), e.read().decode('utf-8', 'replace')
    print('$', cmd[:110])
    print(out.strip()[:600])
    if err.strip(): print('ERR:', err.strip()[:300])
    return out

# 备份 + 覆盖
run('sudo mkdir -p /var/teacher-api/migrations /var/teacher-api/_samples /var/teacher-api/storage/agent-tasks/assets /var/teacher-api/storage/agent-tasks/input && '
    'sudo cp /var/teacher-api/server.js /var/teacher-api/server.js.bak_orchestration && '
    'sudo cp /home/ubuntu/_up_065.sql /var/teacher-api/migrations/065_agent_tasks.sql && '
    'sudo cp /home/ubuntu/_up_taskstore.js /var/teacher-api/server/agent/agentTaskStore.js && '
    'sudo cp /home/ubuntu/_up_gate.js /var/teacher-api/server/agent/qualityGate.js && '
    'sudo cp /home/ubuntu/_up_worker.js /var/teacher-api/server/agent/agentWorker.js && '
    'sudo cp /home/ubuntu/_up_workerboot.js /var/teacher-api/server/agent/agentWorkerBoot.js && '
    'sudo cp /home/ubuntu/_up_registry.js /var/teacher-api/server/agent/toolRegistry.js && '
    'sudo cp /home/ubuntu/_up_router.js /var/teacher-api/server/agent/AgentRouter.js && '
    'sudo cp /home/ubuntu/_up_parser2.js /var/teacher-api/server/teacher/textbook/losslessDocxParser.js && '
    'sudo cp /home/ubuntu/_up_server2.js /var/teacher-api/server.js && '
    'sudo cp /home/ubuntu/_up_engine2.py /var/teacher-api/lossless_rebuild/lossless_engine.py && '
    'sudo cp /home/ubuntu/_up_sample.docx "/var/teacher-api/_samples/立体几何中档及培优.docx" && '
    'sudo chmod -R a+rX /var/teacher-api/storage/agent-tasks && echo FILES_OK')

# 迁移：DB_BACKEND=local → 本地 PG teacherapi
run("sudo -u postgres psql -d teacherapi -f /var/teacher-api/migrations/065_agent_tasks.sql 2>&1 | tail -20")

# 环境变量（幂等追加）
env_lines = [
    ('AGENT_TASK_INPUT_ROOTS', '/var/teacher-api/storage/agent-tasks/input:/var/teacher-api/_samples'),
    ('AGENT_TASK_ASSET_DIR', '/var/teacher-api/storage/agent-tasks/assets'),
    ('AGENT_WORKER_CONCURRENCY', '3'),
    ('AGENT_WORKER_POLL_MS', '700'),
]
for key, value in env_lines:
    run("sudo bash -c 'grep -q \"^{k}=\" /var/teacher-api/.env.local || echo \"{k}={v}\" >> /var/teacher-api/.env.local'".format(k=key, v=value))
run('sudo tail -6 /var/teacher-api/.env.local')

# 语法校验
run('cd /var/teacher-api && node --check server.js && node --check server/agent/agentTaskStore.js && node --check server/agent/qualityGate.js && node --check server/agent/agentWorker.js && node --check server/agent/agentWorkerBoot.js && node --check server/agent/toolRegistry.js && node --check server/agent/AgentRouter.js && node --check server/teacher/textbook/losslessDocxParser.js && echo SYNTAX_OK')

# 重启服务 + 启动独立 Worker（PM2）
run('sudo bash -c "cd /var/teacher-api && pm2 restart teacher-api --update-env; '
    'pm2 delete agent-worker 2>/dev/null; '
    'cd /var/teacher-api && pm2 start server/agent/agentWorkerBoot.js --name agent-worker; '
    'pm2 save; sleep 4; pm2 list | head -14"', timeout=120)
run('sudo pm2 logs agent-worker --lines 14 --nostream 2>&1 | tail -16')
run('curl -s -o /dev/null -w "health=%{http_code}\\n" http://127.0.0.1:3001/api')
c.close()
print('DEPLOY_DONE')
