// 页面渲染冒烟测试（CDP 版 —— 对生产环境可靠）
// ⚠️ 为什么不用 --dump-dom：生产 bundle 3.7MB，virtual-time-budget 会在
//    JS 下载/解析完成前就 dump，得到「root 为空」的假白屏。CDP 能真实等待。
// 用法: node smoke_pages.cjs [baseUrl]
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9334;
const BASE = process.argv[2] || 'http://127.0.0.1:5173';
const PATHS = [
  '/dev/paper-analysis', '/', '/teacher/dashboard', '/teacher/question-bank',
  '/teacher/paper-resources', '/teacher/exam', '/teacher/book-builder',
  '/legal/user-agreement', '/legal/privacy', '/legal/upload-disclaimer',
];

const env = { ...process.env };
for (const k of ['http_proxy', 'https_proxy', 'no_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']) delete env[k];
const udd = path.join(os.tmpdir(), 'edge_smoke_cdp');
const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--ignore-certificate-errors', `--remote-debugging-port=${PORT}`, `--user-data-dir=${udd}`,
  'about:blank',
], { env, stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitCDP() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) return true; } catch {}
    await sleep(400);
  }
  return false;
}

async function evalIn(ws, expr, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const myId = Math.floor(Math.random() * 1e6) + 1000;
    const h = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id === myId) { ws.removeEventListener('message', h); resolve(m.result?.result?.value); }
    };
    ws.addEventListener('message', h);
    ws.send(JSON.stringify({ id: myId, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true } }));
    setTimeout(() => resolve(null), timeoutMs);
  });
}

(async () => {
  if (!await waitCDP()) { console.log('CDP 未就绪'); try { edge.kill(); } catch {} process.exit(1); }

  const r = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' });
  const target = await r.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0;
  const errs = [];
  const send = (method, params = {}) => ws.send(JSON.stringify({ id: ++id, method, params }));

  await new Promise((res, rej) => {
    ws.onopen = () => { send('Runtime.enable'); send('Page.enable'); setTimeout(res, 800); };
    ws.onerror = () => rej(new Error('ws error'));
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        errs.push(`[EXCEPTION] ${d.text} :: ${(d.exception?.description || '').slice(0, 220)}`);
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        const a = (m.params.args || []).map(x => x.value ?? x.description ?? x.type).join(' ');
        errs.push(`[console.error] ${a.slice(0, 220)}`);
      }
    };
  });

  let pass = 0, fail = 0;
  console.log(`base = ${BASE}\n`);
  for (const p of PATHS) {
    errs.length = 0;
    send('Page.navigate', { url: BASE + p });
    await sleep(4500);
    const len = await evalIn(ws, "document.getElementById('root') ? document.getElementById('root').innerHTML.length : -1");
    const text = await evalIn(ws, "document.getElementById('root') ? document.getElementById('root').innerText.slice(0,60) : ''");
    const blank = !(typeof len === 'number' && len >= 40);
    if (blank) fail++; else pass++;
    console.log(`${blank ? '❌ 白屏' : '✅'} ${p.padEnd(40)} root=${String(len).padStart(7)}  ${String(text || '').replace(/\s+/g, ' ').slice(0, 44)}`);
    if (errs.length) errs.slice(0, 2).forEach(e => console.log(`      ${e}`));
  }

  console.log(`\n通过 ${pass} / 失败 ${fail}`);
  try { ws.close(); } catch {}
  try { edge.kill(); } catch {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('失败:', e.message); try { edge.kill(); } catch {} process.exit(1); });
