/**
 * 端到端验证：LLM 版面感知重组 → CSS 模板排版 → PDF
 * 用一段「真实散乱 OCR 文本」（选项粘连/折行/跨页）检验重组质量。
 */
import fs from 'node:fs'
import path from 'node:path'

// 手动加载 .env.local
const envPath = path.join(process.cwd(), '.env.local')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/)
    if (m) process.env[m[1]] = m[2].trim()
  }
}

const RAW = `2027届高三第九次三校联考数学试题卷
一、单选题（本题共8小题，每小题5分，共40分）
1.设(1+2i)(a+i)的实部与虚部相等，其中a为实数，则a等于（  ）A.-3 B.-2 C.2 D.3
2.设全集U=R，集合A={x|x^2-x-2>0}，B={x|x≥1}，则(CUA)∩B=（  ）
A.{x|x>2} B.{x|1<x≤2} C.{x|1≤x≤2} D.{x|1≤x<2}
3.已知函数y=f(x)的部分图象如图所示，则f(x)的解析式可能为（  ）（图略）
A.f(x)=(x^2-9)/(x^2+2x) B.f(x)=(4x)/(x^2-2) C.f(x)=(4cosx)/(x^2-2) D.f(x)=(4sinx)/(x^2+2)
9.下列关于统计的知识，说法正确的是（  ）A.若数据x1,x2,x3,x4的方差为0，则所有的xi(i=1,2,3,4)都相等 B.已知样本数据x1,x2,...,xn(n≥5)，去掉一个最小数和一个最大数后，剩余数据的中位数小于原样本的中位数
C.数据-2，-1，3，7，8，9，10，11的第70百分位数是8.5 D.若一组样本数据(xi,yi)(i=1,2,3,...,n)的对应样本点都在直线y=-0.5x+1上，则这组样本数据的相关系数为-1
10.在棱长为3的正方体ABCD-A1B1C1D1中，点E在棱BB1上且B1E=2EB，点F在正方形A1B1C1D1内运动(含边界)，若EF∥平面ACD1，则（  ）
A.点F的运动轨迹为线段 B.DF的最小值为√17 C.存在点F，使得BF⊥DA1 D.过F，D，B，C四点的球的表面积最小值为187π/9
三、解答题（本题共3小题，共44分）
17.如图，在四棱锥P-ABCD中，底面ABCD是正方形，PA⊥底面ABCD，PA=AB=2。
（1）证明：BD⊥平面PAC；
（2）求二面角A-PB-C的余弦值。`

async function main() {
  const { recomposeExamMarkdown, auditRecomposedMarkdown } = await import('../teacher-api/server/paperTools/examMarkdownRecomposer.js')
  const { generateExamPdf } = await import('../teacher-api/server/paperTools/examLayoutEngine.js')

  console.log('[1] LLM 重组开始…')
  const t0 = Date.now()
  const r = await recomposeExamMarkdown(RAW, { title: '2027届高三第九次三校联考数学试题卷', subject: '数学', grade: '高三' })
  console.log('重组耗时', Math.round((Date.now() - t0) / 1000), 's')
  console.log('重组稿长度', r.markdown.length)
  console.log('审计：题数', r.audit.questionCount, '缺选项', JSON.stringify(r.audit.missingOptions), '断号', JSON.stringify(r.audit.gaps))

  const outDir = path.join(process.cwd(), '_poc/exam_layout_test')
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'recomposed_real.md'), r.markdown, 'utf8')

  // 检查第9题选项是否完整
  const q9 = r.markdown.split(/\n/).reduce((acc, l, i, arr) => {
    if (/^\s*9\s*[.．、]/.test(l)) {
      const block = []
      for (let j = i; j < arr.length && !/^\s*10\s*[.．、]/.test(arr[j]); j++) block.push(arr[j])
      return block.join('\n')
    }
    return acc
  }, '')
  const q9opts = (q9.match(/^\s*[A-D]\s*[.．、]/gm) || []).length
  console.log('第9题选项数（应为4）:', q9opts)
  console.log('第9题片段:\n' + q9.slice(0, 400))

  console.log('\n[2] 套壳排版 → PDF')
  const buf = await generateExamPdf({
    markdown: r.markdown,
    figures: [{ id: '10', dataUrl: null }, { id: '17', dataUrl: null }],
    title: '2027届高三第九次三校联考数学试题卷',
    layout: { columns: 1, paperSize: 'A4', titleColor: '#0f7b4f', accentColor: '#0f7b4f', answerSpace: 'medium' },
  })
  fs.writeFileSync(path.join(outDir, 'exam_recomposed.pdf'), buf)
  console.log('PDF bytes =', buf.length)

  // 生成双栏绿色版本，验证对话式排版
  const buf2 = await generateExamPdf({
    markdown: r.markdown, figures: [], title: '2027届高三第九次三校联考数学试题卷（双栏版）',
    layout: { columns: 2, paperSize: 'A4', titleColor: '#0f7b4f', accentColor: '#0f7b4f', answerSpace: 'small' },
  })
  fs.writeFileSync(path.join(outDir, 'exam_2col_green.pdf'), buf2)
  console.log('双栏 PDF bytes =', buf2.length)
}

main().catch((e) => { console.error('FAIL', e.message, e.stack?.slice(0, 500)); process.exit(1) })
