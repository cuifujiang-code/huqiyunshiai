/**
 * animationPackage.js —— 试卷工具箱增值服务：AI 动画讲解包
 *
 * 复用既有 explainScript.js 的 AI 分镜引擎，把结构化原卷里的题目
 * 打包成一个可离线打开的自包含 HTML 播放器 + scripts.json + 配音稿 txt。
 *
 * 商业约定：只在服务端扣费成功后调用；失败向上抛错，由调用方原路退费。
 */
import JSZip from 'jszip'
import { generateExplainScript } from './explainScript.js'
import { extractQuestions } from './paperAnalysis.js'

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function safeName(s) {
  return String(s || '试卷').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_').slice(0, 60)
}

/** 自包含 HTML 播放器：逐幕播放、键盘左右翻页、公式用 KaTeX（CDN 不可用时显示源码） */
function buildPlayerHtml({ title, scripts }) {
  const data = JSON.stringify(scripts).replace(/</g, '\\u003c')
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${esc(title)} · AI 动画讲解</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css">
<style>
*{box-sizing:border-box}body{margin:0;background:#F5F7FA;color:#1D2129;font-family:"Microsoft YaHei",sans-serif}
.wrap{max-width:1000px;margin:0 auto;padding:24px}
h1{font-size:22px;margin:0 0 4px}.sub{color:#86909C;font-size:13px;margin-bottom:20px}
.card{background:#fff;border:1px solid #E5E6EB;border-radius:14px;padding:22px;margin-bottom:18px;box-shadow:0 2px 10px rgba(0,0,0,.03)}
.qtitle{font-size:15px;font-weight:700;color:#0A9FCF;margin-bottom:10px}.stem{font-size:13px;line-height:1.7;color:#4E5969;margin-bottom:14px}
.stage{background:linear-gradient(135deg,#F0F9FF,#F5F0FF);border-radius:10px;min-height:230px;padding:20px;position:relative}
.scene-title{font-size:18px;font-weight:700;margin-bottom:12px}
.caption{font-size:16px;color:#165DFF;margin:14px 0;min-height:24px}
.formula{font-size:20px;text-align:center;margin:14px 0;min-height:34px}
.board{background:#fff;border-left:3px solid #165DFF;padding:10px 14px;font-size:13px;line-height:1.9;color:#4E5969;margin-top:12px}
.narration{font-size:14px;line-height:1.9;margin-top:14px;color:#1D2129}
.pitfall{margin-top:12px;font-size:12px;color:#874D00;background:#FFFBE6;border-radius:8px;padding:8px 12px}
.ctrl{display:flex;align-items:center;gap:10px;margin-top:14px}
button{border:0;border-radius:8px;background:#165DFF;color:#fff;padding:8px 16px;font-size:13px;cursor:pointer}
button.ghost{background:#F2F3F5;color:#4E5969}.counter{margin-left:auto;color:#86909C;font-size:12px}
.nav{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.nav button{padding:5px 10px;font-size:12px}
@media print{body{background:#fff}.ctrl,.nav{display:none}.card{break-inside:avoid;box-shadow:none}}
</style></head><body><div class="wrap">
<h1>${esc(title)} · AI 动画讲解</h1>
<div class="sub">自动生成分镜 · 支持逐幕播放 / 键盘 ← → 翻页 / 浏览器录制为视频 · 本文件可直接离线打开</div>
<div id="app"></div>
</div>
<script>
const SCRIPTS = ${data};
const app = document.getElementById('app');
function renderMath(s){ try { return window.katex ? katex.renderToString(s,{throwOnError:false,displayMode:true}) : '<code>'+s+'</code>' } catch(e){ return '<code>'+s+'</code>' } }
SCRIPTS.forEach((item, qi) => {
  const scenes = (item.script && item.script.scenes) || [];
  const card = document.createElement('div'); card.className='card';
  let idx = 0;
  const paint = () => {
    const sc = scenes[idx] || {};
    const an = sc.animation || {};
    const board = (sc.boardText||[]).map(t=>'<div>'+t+'</div>').join('');
    const pitfalls = ((item.script&&item.script.pitfalls)||[]).map(t=>'<div>· '+t+'</div>').join('');
    card.innerHTML =
      '<div class="qtitle">第 '+item.no+' 题 · '+((item.script&&item.script.topic)||'讲解')+'</div>'+
      '<div class="stem">'+item.question.replace(/</g,'&lt;')+'</div>'+
      '<div class="stage"><div class="scene-title">'+((sc.title)||'')+'</div>'+
      '<div class="caption">'+(an.caption||'')+'</div>'+
      (an.latex ? '<div class="formula">'+renderMath(an.latex)+'</div>' : '')+
      (board ? '<div class="board">'+board+'</div>' : '')+
      '<div class="narration">'+(sc.narration||'')+'</div></div>'+
      (pitfalls ? '<div class="pitfall"><b>易错点</b>'+pitfalls+'</div>' : '')+
      '<div class="ctrl"><button id="prev" class="ghost">← 上一幕</button><button id="next">下一幕 →</button>'+
      '<span class="counter">'+(idx+1)+' / '+scenes.length+'　建议 '+(sc.duration||0)+' 秒</span></div>'+
      '<div class="nav">'+scenes.map((s,i)=>'<button class="jump" data-i="'+i+'">'+(i+1)+' '+((s.title||'').slice(0,10))+'</button>').join('')+'</div>';
    card.querySelector('#prev').onclick=()=>{idx=(idx-1+scenes.length)%scenes.length;paint()};
    card.querySelector('#next').onclick=()=>{idx=(idx+1)%scenes.length;paint()};
    card.querySelectorAll('.jump').forEach(b=>{b.onclick=()=>{idx=Number(b.dataset.i);paint()}});
  };
  app.appendChild(card); paint();
});
document.addEventListener('keydown',e=>{
  const btns = document.querySelectorAll('.ctrl #next, .ctrl #prev');
  if(e.key==='ArrowRight') btns[0] && btns[0].click();
  if(e.key==='ArrowLeft') btns[1] && btns[1].click();
});
</script></body></html>`
}

/**
 * 生成动画讲解包
 * @returns {Promise<{buffer:Buffer,count:number,scenes:number,warnings:string[]}>}
 */
export async function buildAnimationPackage({
  markdown = '', title = '试卷', subject = '数学', grade = '高一',
  maxQuestions = 3, onProgress,
} = {}) {
  const questions = extractQuestions(markdown).slice(0, Math.max(1, Math.min(8, maxQuestions)))
  if (!questions.length) throw new Error('未识别到可生成动画的题目')

  const scripts = []
  const warnings = []
  for (const q of questions) {
    onProgress?.({ phase: 'animation', no: q.no, total: questions.length })
    try {
      const script = await generateExplainScript({
        question: q.text, answer: '', analysis: '', subject, grade, style: '课堂讲授',
      })
      scripts.push({ no: q.no, question: q.text, script })
    } catch (e) {
      warnings.push(`第 ${q.no} 题动画脚本生成失败，已跳过：${String(e?.message || '未知错误').slice(0, 80)}`)
    }
  }
  if (!scripts.length) throw new Error('动画脚本全部生成失败，已自动退费，请重试')

  const html = buildPlayerHtml({ title, scripts })
  const narration = scripts.map((s) =>
    `第 ${s.no} 题\n${(s.script.scenes || []).map((x) => x.narration).filter(Boolean).join('\n\n')}`,
  ).join('\n\n──────────\n\n')
  const zip = new JSZip()
  zip.file(`${safeName(title)}_动画讲解.html`, html)
  zip.file('scripts.json', JSON.stringify(scripts, null, 2))
  zip.file('配音稿.txt', narration)
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  return {
    buffer,
    count: scripts.length,
    scenes: scripts.reduce((n, s) => n + ((s.script.scenes || []).length), 0),
    warnings,
  }
}
