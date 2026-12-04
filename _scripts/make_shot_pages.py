"""生成截图用的本地 Harness 页面（只在构建产物目录写临时文件，不改源码）。

用真实构建产物 + 本地 Mock 登录态 + Mock API 响应，在 Edge 里渲染真实页面，
用于验证第二阶段「公式不再裸奔 / 页面不白屏」的视觉结果。
"""
import io
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, 'dist_stage2')
TEMPLATE = io.open(os.path.join(DIST, 'index.html'), encoding='utf-8').read()

UID = '11111111-1111-4111-8111-111111111111'
PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AF+7b0AAAAASUVORK5CYII='

QUESTIONS = [
    {
        'id': 'q-shot-1', 'teacher_id': UID, 'subject': '数学', 'grade': '高二',
        'knowledge_point': '二次函数最值', 'question_type': '选择题', 'difficulty': '中等',
        'content': '已知 $f(x)=x^2-2x+3$，则 $f(x)$ 的最小值为 $\\frac{?}{?}$。如图所示：<img src="data:image/png;base64,' + PNG + '" />',
        'options': ['A. $1$', 'B. $2$', 'C. $3$', 'D. $4$'],
        'answer': 'B', 'analysis': '配方得 $f(x)=(x-1)^2+2$，故最小值为 $2$。',
        'source': '题库', 'tags': ['二次函数'], 'latex_blocks': [], 'visibility': 'public',
    },
    {
        'id': 'q-shot-2', 'teacher_id': UID, 'subject': '数学', 'grade': '高二',
        'knowledge_point': '三角恒等变换', 'question_type': '计算题', 'difficulty': '较难',
        'content': '设 $\\alpha\\in(0,\\frac{\\pi}{2})$，且 $\\sin\\alpha=\\frac{3}{5}$，求 $\\cos 2\\alpha$ 的值。',
        'options': [], 'answer': '$\\cos 2\\alpha=\\frac{7}{25}$',
        'analysis': '由二倍角公式 $\\cos 2\\alpha=1-2\\sin^2\\alpha=1-2\\times\\frac{9}{25}=\\frac{7}{25}$。',
        'source': '题库', 'tags': ['三角函数'], 'latex_blocks': [], 'visibility': 'public',
    },
]

MOCK_JS = r'''
(function () {
  var UID = '__UID__';
  var QUESTIONS = __QUESTIONS__;
  var PNG = '__PNG__';
  try {
    localStorage.setItem('huaqi_local_session', JSON.stringify({ userId: UID }));
    localStorage.setItem('huaqi_local_profiles', JSON.stringify((function () {
      var m = {}; m[UID] = { id: UID, phone: '+8613800009999', role: '__ROLE__', created_at: new Date().toISOString() }; return m;
    })()));
    localStorage.setItem('huaqi.auth.token', 'shot-mock-token');
  } catch (e) {}

  history.replaceState({}, '', '__ROUTE__');

  function json(data) {
    return Promise.resolve(new Response(JSON.stringify(data), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    }));
  }
  var origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    if (url.indexOf('/api/teacher/questions') >= 0) {
      return json({ success: true, items: QUESTIONS, total: QUESTIONS.length, page: 1, pageSize: 100, visibility: 'all' });
    }
    if (url.indexOf('/api/teacher/student-analytics') >= 0) {
      return json({ success: true, scope: 'class', totalStudents: 42, totalMistakes: 318,
        classRadar: [{ label: '二次函数', score: 62, wrongCount: 46, avgLostRate: 0.38 },
                     { label: '三角函数', score: 71, wrongCount: 31, avgLostRate: 0.29 }],
        topKnowledgePoints: [{ knowledge_point: '二次函数最值', wrongCount: 46, studentCount: 21, avgLostRate: 0.38 },
                             { knowledge_point: '三角恒等变换', wrongCount: 31, studentCount: 17, avgLostRate: 0.29 }],
        students: [] });
    }
    if (url.indexOf('/api/teacher/analytics/dashboard') >= 0) {
      return json({ success: true, stats: { totalQuestions: 1280, totalStudents: 42 },
        knowledge_heatmap: [{ knowledge_point: '二次函数', question_count: 86, total_attempts: 310, avg_error_rate: 0.36 }],
        high_error_questions: QUESTIONS });
    }
    if (url.indexOf('/api/membership/quota') >= 0) {
      return json({ success: true, quota: { userId: UID, role: '__ROLE__', membershipType: 'teacher_monthly',
        expiresAt: null, exam: { allowed: true, remaining: 86, limit: 100, used: 14, reason: '' },
        diagnosis: { allowed: false, remaining: 0, limit: 0, used: 0, reason: '' } } });
    }
    if (url.indexOf('/api/wallet/balance') >= 0) {
      return json({ success: true, balance: 520, wallet: { balance: 520, total_earned: 620, total_spent: 100 } });
    }
    if (url.indexOf('/api/generate-exam') >= 0) {
      return json({ success: true, message: '试卷生成成功', isMockFallback: false, exam: {
        title: '高二数学 · 函数与三角专项卷', duration: 90, totalScore: 100,
        subject: '数学', grade: '高二', difficulty: '中等', source: 'ai',
        questions: [
          { id: 1, type: '选择题', content: '已知 $f(x)=x^2-2x+3$，则 $f(x)$ 的最小值为（ ）。',
            options: ['A. $1$', 'B. $2$', 'C. $3$', 'D. $4$'], answer: 'B',
            analysis: '配方得 $f(x)=(x-1)^2+2$，故最小值为 $2$。', knowledgeTags: ['二次函数'], score: 5 },
          { id: 2, type: '计算题', content: '设 $\\alpha\\in(0,\\frac{\\pi}{2})$，且 $\\sin\\alpha=\\frac{3}{5}$，求 $\\cos 2\\alpha$。',
            options: [], answer: '$\\cos 2\\alpha=\\frac{7}{25}$',
            analysis: '$\\cos 2\\alpha=1-2\\sin^2\\alpha=\\frac{7}{25}$。', knowledgeTags: ['三角恒等变换'], score: 10 },
        ] } });
    }
    if (url.indexOf('/api/') >= 0 || url.indexOf('/assets/') >= 0) {
      return json({ success: true, items: [], total: 0, data: {}, stats: {} });
    }
    return origFetch(input, init);
  };
})();
'''

AUTO_GENERATE = '''
<script>
setTimeout(function () {
  var buttons = Array.prototype.slice.call(document.querySelectorAll('button'));
  var b = buttons.find(function (x) { return (x.textContent || '').indexOf('立即生成') >= 0 || (x.textContent || '').indexOf('一键生成试卷') >= 0; });
  if (b) b.click();
}, 1200);
</script>
'''

PAGES = [
    ('shot_lesson.html', '/teacher/lesson-prep', 'teacher', ''),
    ('shot_bank.html', '/teacher/question-bank', 'teacher', ''),
    ('shot_exam.html', '/teacher/exam', 'teacher', ''),
    ('shot_exam_generated.html', '/teacher/exam', 'teacher', AUTO_GENERATE),
    ('shot_analytics.html', '/teacher/analytics', 'teacher', ''),
]

for filename, route, role, extra in PAGES:
    script = (MOCK_JS.replace('__UID__', UID)
              .replace('__QUESTIONS__', json.dumps(QUESTIONS, ensure_ascii=False))
              .replace('__PNG__', PNG)
              .replace('__ROLE__', role)
              .replace('__ROUTE__', route))
    html = TEMPLATE.replace('<div id="root"></div>',
                            '<script>' + script + '</script><div id="root"></div>' + extra)
    out = os.path.join(DIST, filename)
    io.open(out, 'w', encoding='utf-8').write(html)
    print('generated', out)
