// 教师端页面截图（Edge CDP 版）
// 用法: node capture_pages.cjs <输出目录> <路径1> [路径2 ...]
// 自动注入本地 mock 教师登录态；截图保存为 PNG 文件。
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9337;
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const OUTDIR = process.argv[2] || path.join(os.tmpdir(), 'hq_shots');
const PATHS = process.argv.slice(3);
fs.mkdirSync(OUTDIR, { recursive: true });

const TEACHER_ID = '00000000-0000-4000-8000-000013800000';
const MOCK_JS = `(() => {
  const id = '${TEACHER_ID}';
  localStorage.setItem('huaqi_local_profiles', JSON.stringify({[id]:{id,phone:'+8613800000000',role:'teacher',created_at:new Date().toISOString()}}));
  localStorage.setItem('huaqi_local_session', JSON.stringify({userId:id}));
  return 'ok';
})()`;

const env = { ...process.env };
for (const k of ['http_proxy', 'https_proxy', 'no_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']) delete env[k];
const udd = path.join(os.tmpdir(), 'edge_capture_cdp_' + Date.now());
const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--ignore-certificate-errors', `--remote-debugging-port=${PORT}`, `--user-data-dir=${udd}`,
  '--window-size=1440,900', 'about:blank',
], { env, stdio: 'ignore' });

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitCDP() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) return true; } catch {}
    await sleep(400);
  }
  return false;
}

function rpc(ws, id, method, params = {}) {
  return new Promise((resolve) => {
    const h = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id === id) { ws.removeEventListener('message', h); resolve(m.result); }
    };
    ws.addEventListener('message', h);
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { ws.removeEventListener('message', h); resolve(null); }, 20000);
  });
}

async function evalIn(ws, idRef, expr) {
  const r = await rpc(ws, ++idRef.n, 'Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  return r?.result?.value;
}

(async () => {
  if (!await waitCDP()) { console.log('CDP 未就绪'); try { edge.kill(); } catch {} process.exit(1); }
  const r = await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' });
  const target = await r.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const idRef = { n: 100 };

  await rpc(ws, ++idRef.n, 'Page.enable');
  await rpc(ws, ++idRef.n, 'Runtime.enable');
  // 在每次文档加载前注入 mock 登录态（最可靠，避免 SPA 路由跳转覆盖）
  await rpc(ws, ++idRef.n, 'Page.addScriptToEvaluateOnNewDocument', { source: MOCK_JS });
  console.log('mock login: injected on new document');

  for (const p of PATHS) {
    const url = /^https?:\/\//i.test(p) ? p : BASE + p;
    await rpc(ws, ++idRef.n, 'Page.navigate', { url });
    await sleep(9000);
    const info = await evalIn(ws, idRef, `(() => { const el=document.getElementById('root'); return JSON.stringify({len:el?el.innerHTML.length:-1,text:el?el.innerText.slice(0,120):'',title:document.title,href:location.href}); })()`);
    let parsed = {}; try { parsed = JSON.parse(info || '{}'); } catch {}
    const shot = await rpc(ws, ++idRef.n, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const name = (parsed.href || url).replace(/^https?:\/\//, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '') || 'home';
    const file = path.join(OUTDIR, name + '.png');
    if (shot?.data) fs.writeFileSync(file, Buffer.from(shot.data, 'base64'));
    console.log(`${p} -> ${file}  root=${parsed.len}  text=${String(parsed.text || '').replace(/\s+/g, ' ').slice(0, 80)}`);
  }
  try { ws.close(); } catch {}
  try { edge.kill(); } catch {}
  process.exit(0);
})().catch(e => { console.error('失败:', e.message); try { edge.kill(); } catch {} process.exit(1); });
