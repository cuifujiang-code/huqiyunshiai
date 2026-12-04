// 带 mock 题库数据的教师端截图（验证详情展开 / 公式渲染 / 脏数据防御）
// 用法: node capture_mock.cjs <输出目录>
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9338;
const BASE = 'http://localhost:5173';
const OUTDIR = process.argv[2] || path.join(os.tmpdir(), 'hq_mock_shots');
fs.mkdirSync(OUTDIR, { recursive: true });

const TEACHER_ID = '00000000-0000-4000-8000-000013800000';
// 脏数据：options 是换行字符串、tags 是 null、latex_blocks 是字符串 —— 旧代码会直接崩
const MOCK_QUESTION = {
  id: 'abc12345-0000-4000-8000-000000000001',
  content: '已知函数 $f(x)=\\frac{x^2-1}{x+1}$，则 $f(2)$ 的值为（ ）',
  options: 'A．$\\sqrt{2}$\nB．$1$\nC．$\\frac{3}{2}$\nD．$2$',
  answer: 'B',
  analysis: '将 $x=2$ 代入：$f(2)=\\frac{4-1}{3}=1$，故选 B。注意 $\\frac{x^2-1}{x+1}=x-1$（$x\\neq-1$）。',
  tags: null,
  latex_blocks: 'x^2-1',
  question_type: '选择题', difficulty: '基础', subject: '数学', grade: '高一',
  knowledge_point: '复数', ability_dimension: '逻辑推理', source: '高一拆题', intent_tags: ['复数','共轭复数运算','代数转化'], intent_detail: '共轭复数的代数变形',
  visibility: 'personal', updated_at: '2026-11-26T10:00:00Z',
};

const INJECT = String.raw`(() => {
  const id = '${TEACHER_ID}';
  localStorage.setItem('huaqi_local_profiles', JSON.stringify({[id]:{id,phone:'+8613800000000',role:'teacher',created_at:new Date().toISOString()}}));
  localStorage.setItem('huaqi_local_session', JSON.stringify({userId:id}));
  const q = ${JSON.stringify(MOCK_QUESTION)};
  const mockExam = {
    title:'单元测试卷', subject:'数学', grade:'高一', totalScore:6, intentFilter:'',
    sections:[{
      question_type:'选择题',
      questions:[
        {number:1,score:3,content:'已知函数 $f(x)=\\frac{x^2-1}{x+1}$，则 $f(2)$ 的值为（ ）',options:['A．$\\sqrt{2}$','B．$1$','C．$\\frac{3}{2}$','D．$2$'],answer:'B',analysis:'代入 $x=2$ 得 $f(2)=1$。',knowledge_point:'函数',difficulty:'基础',source:'高一拆题'},
        {number:2,score:3,content:'设集合 $A=\\{x\\mid x^2-3x+2=0\\}$，则 $A$ 的真子集个数为',options:[],answer:'3',analysis:'$A=\\{1,2\\}$，真子集 $2^2-1=3$ 个。',knowledge_point:'集合',difficulty:'中等',source:'高二拆题'}
      ]
    }]
  };
  const orig = window.fetch.bind(window);
  window.fetch = async function(input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf('/api/teacher/questions') >= 0 && (!init || !init.method || init.method === 'GET')) {
      return new Response(JSON.stringify({success:true,items:[q],total:1,page:1,pageSize:10,visibility:'personal'}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    if (url.indexOf('/api/teacher/exam-builder') >= 0 && init && init.method === 'POST' && url.indexOf('/replace') < 0) {
      return new Response(JSON.stringify({success:true,exam:mockExam}),{status:200,headers:{'Content-Type':'application/json'}});
    }
    return orig(input, init);
  };
  return 'injected';
})()`;

const env = { ...process.env };
for (const k of ['http_proxy','https_proxy','no_proxy','HTTP_PROXY','HTTPS_PROXY','NO_PROXY']) delete env[k];
const udd = path.join(os.tmpdir(), 'edge_mock_cdp_' + Date.now());
const edge = spawn(EDGE, [
  '--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check',
  '--ignore-certificate-errors',`--remote-debugging-port=${PORT}`,`--user-data-dir=${udd}`,
  '--window-size=1440,900','about:blank',
], { env, stdio:'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitCDP(){for(let i=0;i<60;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}/json/version`);if(r.ok)return true}catch{}await sleep(400)}return false}
function rpc(ws,id,method,params={}){return new Promise(res=>{const h=ev=>{let m;try{m=JSON.parse(ev.data)}catch{return}if(m.id===id){ws.removeEventListener('message',h);res(m.result)}};ws.addEventListener('message',h);ws.send(JSON.stringify({id,method,params}));setTimeout(()=>{ws.removeEventListener('message',h);res(null)},20000)})}
async function evalIn(ws,n,expr){const r=await rpc(ws,n,'Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});return r?.result?.value}

(async()=>{
  if(!await waitCDP()){try{edge.kill()}catch{}process.exit(1)}
  const t=await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`,{method:'PUT'})).json();
  const ws=new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej});
  let n=100;
  await rpc(ws,++n,'Page.enable'); await rpc(ws,++n,'Runtime.enable');
  await rpc(ws,++n,'Page.addScriptToEvaluateOnNewDocument',{source:INJECT});
  console.log('mock injected');

  const shots=[
    ['题库列表', BASE+'/teacher/question-bank', null],
    ['题库详情展开', BASE+'/teacher/question-bank', `(function(){var els=document.querySelectorAll('[role="button"]');for(var i=0;i<els.length;i++){if(els[i].innerText.indexOf('点击查看解析')>=0){els[i].click();return 'clicked:'+i}}return 'no-card'})()`],
    ['备课公式', BASE+'/teacher/lesson-prep', null],
    ['组卷结果预览', BASE+'/teacher/exam-builder', `(function(){var bs=Array.from(document.querySelectorAll('button'));var b=bs.find(x=>x.innerText.indexOf('前往选题')>=0||x.innerText.indexOf('智能生成试卷')>=0);if(b){b.click();return 'build clicked'}return 'no build button'})()`],
    ['组卷编辑弹窗', BASE+'/teacher/exam-builder', `(function(){var bs=Array.from(document.querySelectorAll('button'));var b=bs.find(x=>x.innerText.indexOf('智能生成试卷')>=0);if(b)b.click();setTimeout(function(){var es=Array.from(document.querySelectorAll('button'));var e=es.find(x=>x.innerText.indexOf('编辑')>=0&&x.innerText.indexOf('换一题')<0);if(e)e.click()},1200);return 'edit scheduled'})()`],
  ];
  for(const [label,url,action] of shots){
    await rpc(ws,++n,'Page.navigate',{url}); await sleep(5500);
    if(action){ console.log('  action:', await evalIn(ws,++n,action)); await sleep(3500) }
    const info=await evalIn(ws,++n,`(()=>{const el=document.getElementById('root');return JSON.stringify({len:el?el.innerHTML.length:-1,text:el?el.innerText.slice(0,100):''})})()`);
    const shot=await rpc(ws,++n,'Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    const file=path.join(OUTDIR,label+'.png');
    if(shot?.data)fs.writeFileSync(file,Buffer.from(shot.data,'base64'));
    console.log(`${label} -> ${file}  ${String(info||'').slice(0,120)}`);
  }
  try{ws.close()}catch{} try{edge.kill()}catch{} process.exit(0);
})().catch(e=>{console.error('失败:',e.message);try{edge.kill()}catch{}process.exit(1)});
