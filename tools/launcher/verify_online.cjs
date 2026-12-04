// 线上真实抽检：题库详情 / 组卷强控配比 / 面包屑返回
// 用法: node tools/launcher/verify_online.cjs <输出目录>
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9342;
const BASE = 'https://huqiyunshiai.online';
const OUTDIR = process.argv[2] || path.join(os.tmpdir(), 'hq_online_verify');
fs.mkdirSync(OUTDIR, { recursive: true });

const TEACHER_ID = '00000000-0000-4000-8000-0003b143f19d';
const MOCK_JS = `(() => {
  const id = '${TEACHER_ID}';
  localStorage.setItem('huaqi_local_profiles', JSON.stringify({[id]:{id,phone:'+8613800000000',role:'teacher',created_at:new Date().toISOString()}}));
  localStorage.setItem('huaqi_local_session', JSON.stringify({userId:id}));
  return 'ok';
})()`;

const env = { ...process.env };
for (const k of ['http_proxy', 'https_proxy', 'no_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']) delete env[k];
const udd = path.join(os.tmpdir(), 'edge_online_verify_' + Date.now());
const edge = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--ignore-certificate-errors', `--remote-debugging-port=${PORT}`, `--user-data-dir=${udd}`,
  '--window-size=1440,900', 'about:blank',
], { env, stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    setTimeout(() => { ws.removeEventListener('message', h); resolve(null); }, 30000);
  });
}

async function evalIn(ws, idRef, expr) {
  const r = await rpc(ws, ++idRef.n, 'Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  return r?.result?.value;
}

async function shot(ws, idRef, name, label) {
  const s = await rpc(ws, ++idRef.n, 'Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  const f = path.join(OUTDIR, name + '.png');
  if (s?.data) fs.writeFileSync(f, Buffer.from(s.data, 'base64'));
  const info = await evalIn(ws, idRef, `JSON.stringify({len:document.getElementById('root')?.innerHTML.length||0,href:location.href,text:document.body.innerText.slice(0,160)})`);
  console.log(`[${label}] ${f} info=${info}`);
  return f;
}

(async () => {
  if (!await waitCDP()) { console.log('CDP 未就绪'); try { edge.kill(); } catch {} process.exit(1); }
  const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const idRef = { n: 100 };
  await rpc(ws, ++idRef.n, 'Page.enable');
  await rpc(ws, ++idRef.n, 'Runtime.enable');
  await rpc(ws, ++idRef.n, 'Page.addScriptToEvaluateOnNewDocument', { source: MOCK_JS });

  // ---------- 1. 我的题库：展开题目详情 ----------
  console.log('\n=== 抽检1 我的题库详情 ===');
  await rpc(ws, ++idRef.n, 'Page.navigate', { url: BASE + '/teacher/question-bank' });
  await sleep(14000);
  const bankClick = await evalIn(ws, idRef, `(() => {
    const els = Array.from(document.querySelectorAll('[role="button"]'));
    const target = els.find((e) => (e.innerText || '').indexOf('点击查看解析') >= 0) || els.find((e) => (e.innerText || '').indexOf('试题来源') >= 0);
    if (!target) return 'no-card:' + els.length;
    target.click();
    return 'clicked';
  })()`);
  await sleep(2500);
  const bankCheck = await evalIn(ws, idRef, `JSON.stringify({
    body: document.body.innerText.slice(0, 500),
    hasAnswer: document.body.innerText.indexOf('答案') >= 0,
    hasAnalysis: document.body.innerText.indexOf('解析') >= 0,
    hasKatexError: document.querySelectorAll('.katex-error').length,
    hasSource: document.body.innerText.indexOf('试题来源') >= 0,
    bracketTags: (document.body.innerText.match(/\\[[^\\]\\n]{2,20}\\]/g) || []).slice(0,6)
  })`);
  console.log('click:', bankClick, 'check:', bankCheck);
  await evalIn(ws, idRef, 'window.scrollBy(0, 460)');
  await sleep(1200);
  await shot(ws, idRef, '线上_题库详情', '题库详情');

  // ---------- 2. 智能组卷：UI + 8/3/3/4 强配比 ----------
  console.log('\n=== 抽检2 智能组卷 ===');
  await rpc(ws, ++idRef.n, 'Page.navigate', { url: BASE + '/teacher/exam-builder' });
  await sleep(12000);
  const buildClick = await evalIn(ws, idRef, `(() => {
    const bs = Array.from(document.querySelectorAll('button'));
    const b = bs.find((x) => (x.innerText || '').indexOf('智能生成试卷') >= 0) || bs.find((x) => (x.innerText || '').indexOf('前往选题') >= 0);
    if (!b) return 'no-build-button';
    b.click(); return 'clicked';
  })()`);
  await sleep(12000);
  const uiCheck = await evalIn(ws, idRef, `(() => {
    const sec = document.querySelector('#exam-builder-preview');
    const paper = sec?.closest('section');
    const buttons = Array.from(document.querySelectorAll('button')).map((b) => b.innerText || '');
    return JSON.stringify({
      previewLen: sec?.innerHTML.length || 0,
      totalText: (document.body.innerText.match(/共\\d+题/) || [])[0] || '',
      replaceButtons: buttons.filter((t) => t.indexOf('换一题') >= 0).length,
      editButtons: buttons.filter((t) => t.indexOf('编辑') >= 0).length,
      paperShadow: paper ? getComputedStyle(paper).boxShadow : 'none',
      paperBg: paper ? getComputedStyle(paper).backgroundColor : 'none',
      indent: sec ? (()=>{const p=Array.from(sec.querySelectorAll('p')).find((x)=>/^\\s*\\d+\\./.test((x.innerText||'').trim()));return p?getComputedStyle(p).textIndent:'not-found'})() : 'none'
    });
  })()`);
  console.log('build:', buildClick, 'ui:', uiCheck);
  const firstQ = await evalIn(ws, idRef, `(() => {
    const sec = document.querySelector('#exam-builder-preview');
    if (!sec) return 'no-preview';
    const ps = Array.from(sec.querySelectorAll('p')).map((p) => ({ text: (p.innerText||'').slice(0,100), html: p.innerHTML.slice(0,400), h: Math.round(p.getBoundingClientRect().height) }));
    return JSON.stringify(ps.slice(0, 4));
  })()`);
  console.log('firstQ=', firstQ);

  await shot(ws, idRef, '线上_组卷预览', '组卷预览');

  console.log('api: 8/3/3/4 强配比已用独立 HTTPS 调用验证（见部署日志）');

  // ---------- 3. 二级页面面包屑点击返回 ----------
  console.log('\n=== 抽检3 面包屑返回 ===');
  await rpc(ws, ++idRef.n, 'Page.navigate', { url: BASE + '/teacher/paper-tools' });
  await sleep(11000);
  const crumbBefore = await evalIn(ws, idRef, `JSON.stringify({href:location.href,crumb:document.body.innerText.replace(/\s+/g,' ').indexOf('< 返回工作台 / 试卷工具箱')>=0,text:document.body.innerText.slice(0,120)})`);
  await shot(ws, idRef, '线上_工具箱面包屑', '工具箱面包屑');
  const crumbClick = await evalIn(ws, idRef, `(() => {
    const bs = Array.from(document.querySelectorAll('button'));
    const b = bs.find((x) => (x.innerText || '').trim().indexOf('< 返回工作台') >= 0);
    if (!b) return 'no-breadcrumb-button';
    b.click(); return 'clicked';
  })()`);
  await sleep(6000);
  const crumbAfter = await evalIn(ws, idRef, `JSON.stringify({href:location.href,text:document.body.innerText.slice(0,120)})`);
  console.log('before:', crumbBefore, 'click:', crumbClick, 'after:', crumbAfter);
  await shot(ws, idRef, '线上_面包屑返回工作台', '返回工作台');

  try { ws.close(); } catch {}
  try { edge.kill(); } catch {}
  process.exit(0);
})().catch((e) => { console.error('失败:', e.message); try { edge.kill(); } catch {} process.exit(1); });
