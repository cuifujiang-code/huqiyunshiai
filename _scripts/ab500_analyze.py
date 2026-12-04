# -*- coding: utf-8 -*-
"""
500题 A/B 测试 · 质量对比分析
A组：DeepSeek 生成 + 豆包批判后取最深非套话标签
B组：A组基础上经主脑裁决器裁决
输出 _reports/agent/ab500_analysis.json + HTML 数据表片段
"""
import json, os, statistics
from collections import Counter, defaultdict

ROOT = r'E:/华祺云师AI/_reports/agent'
RES = os.path.join(ROOT, 'ab500_results.json')
OUT = os.path.join(ROOT, 'ab500_analysis.json')

d = json.load(open(RES, encoding='utf-8'))
rs = [r for r in d['results'] if r.get('groupA') is not None]
N = len(rs)

BUZZ_WORDS = ['核心素养','综合素养','逻辑推理','数学运算','数形结合','函数与方程','考查立体几何','考查导数','综合运用知识']
def is_buzz(s):
    s = str(s or '')
    return any(w in s for w in BUZZ_WORDS) or len(s) < 8

# 整体指标
gen_parsed = sum(1 for r in rs if isinstance(r.get('generator'), list) and len(r['generator']) == 3)
crit_parsed = sum(1 for r in rs if r.get('critic'))
a_empty = sum(1 for r in rs if not (r.get('groupA') or {}).get('intent'))
a_buzz = sum(1 for r in rs if is_buzz((r.get('groupA') or {}).get('intent')))
b_buzz = sum(1 for r in rs if is_buzz((r.get('groupB') or {}).get('intent')))

# 深度
a_depth = [(r.get('groupA') or {}).get('depth', 0) for r in rs]
b_depth = [(r.get('groupB') or {}).get('depth', 0) for r in rs]
gain = [(r.get('groupB') or {}).get('depthGain', 0) for r in rs]

# 主脑修正率：B 组 source 为 brain-pattern（注入了深层结构）或发生了套话剔除
corrected = sum(1 for r in rs if (r.get('groupB') or {}).get('source','').startswith('brain-pattern'))
buzz_removed = sum(1 for r in rs if any(c.get('type')=='BUZZWORD_REMOVED' for c in (r.get('groupB') or {}).get('corrections',[])))
critic_adopted = sum(1 for r in rs if (r.get('groupB') or {}).get('criticBoost'))

# 按分层统计
by_tier = defaultdict(lambda: {'n':0,'a_buzz':0,'b_buzz':0,'corrected':0,'gain':0,'a_depth':0,'b_depth':0})
for r in rs:
    t = r.get('tier','normal')
    x = by_tier[t]
    x['n'] += 1
    x['a_buzz'] += int(is_buzz((r.get('groupA') or {}).get('intent')))
    x['b_buzz'] += int(is_buzz((r.get('groupB') or {}).get('intent')))
    x['corrected'] += int((r.get('groupB') or {}).get('source','').startswith('brain-pattern'))
    x['gain'] += (r.get('groupB') or {}).get('depthGain',0)
    x['a_depth'] += (r.get('groupA') or {}).get('depth',0)
    x['b_depth'] += (r.get('groupB') or {}).get('depth',0)

for t, x in by_tier.items():
    n = x['n'] or 1
    x['a_buzz_rate'] = round(x['a_buzz']/n, 3)
    x['b_buzz_rate'] = round(x['b_buzz']/n, 3)
    x['correct_rate'] = round(x['corrected']/n, 3)
    x['avg_gain'] = round(x['gain']/n, 2)
    x['a_depth_avg'] = round(x['a_depth']/n, 2)
    x['b_depth_avg'] = round(x['b_depth']/n, 2)

# 主脑标签 TOP（只统计 <=16 字的短方法名，排除兜底把整句 intent 当 method 的情况）
methods = Counter((r.get('groupB') or {}).get('method','') for r in rs
                  if len(str((r.get('groupB') or {}).get('method',''))) <= 16 and not is_buzz((r.get('groupB') or {}).get('method')))

# 实质改写率：B 组 intent 与 A 组 intent 文本不同（主脑真的改了内容）
rewritten = sum(1 for r in rs
                if str((r.get('groupB') or {}).get('intent','')).strip() != str((r.get('groupA') or {}).get('intent','')).strip())
# 教研级标签命中率：B 组 method 来自模式库（brain-pattern）
teaching_label = sum(1 for r in rs if (r.get('groupB') or {}).get('source','').startswith('brain-pattern'))

analysis = {
    'total': N,
    'valid': d.get('valid', N),
    'note': d.get('note',''),
    'rewrite_rate': round(rewritten/N, 3),
    'teaching_label_rate': round(teaching_label/N, 3),
    'api': {'calls': d.get('apiCalls'), 'fails': d.get('apiFails'), 'elapsedSec': d.get('elapsedSec')},
    'balance': d.get('balance'),
    'parse': {'gen_3items_rate': round(gen_parsed/N,3), 'critic_rate': round(crit_parsed/N,3)},
    'groupA': {'empty': a_empty, 'buzz_rate': round(a_buzz/N,3), 'avg_depth': round(statistics.mean(a_depth),2)},
    'groupB': {'buzz_rate': round(b_buzz/N,3), 'avg_depth': round(statistics.mean(b_depth),2),
               'avg_depth_gain': round(statistics.mean(gain),2),
               'brain_correct_rate': round(corrected/N,3),
               'buzz_removed_rate': round(buzz_removed/N,3),
               'critic_adopted_rate': round(critic_adopted/N,3)},
    'by_tier': dict(by_tier),
    'top_methods': methods.most_common(12),
}
json.dump(analysis, open(OUT,'w',encoding='utf-8'), ensure_ascii=False, indent=2)

print('=== A/B 分析 (N=%d) ===' % N)
print('API:', analysis['api'])
print('余额:', analysis['balance'])
print('解析成功率: gen3=%.1f%% critic=%.1f%%' % (analysis['parse']['gen_3items_rate']*100, analysis['parse']['critic_rate']*100))
print('A组: 套话率=%.1f%% 平均深度=%.2f' % (analysis['groupA']['buzz_rate']*100, analysis['groupA']['avg_depth']))
print('B组: 套话率=%.1f%% 平均深度=%.2f 深度提升=%.2f 主脑修正率=%.1f%%' % (
    analysis['groupB']['buzz_rate']*100, analysis['groupB']['avg_depth'],
    analysis['groupB']['avg_depth_gain'], analysis['groupB']['brain_correct_rate']*100))
print('\n分层:')
for t, x in by_tier.items():
    print('  %-8s n=%3d A套话=%.0f%% B套话=%.0f%% 修正率=%.0f%% 深度 %.2f→%.2f' % (
        t, x['n'], x['a_buzz_rate']*100, x['b_buzz_rate']*100, x['correct_rate']*100,
        x['a_depth_avg'], x['b_depth_avg']))
print('\nTOP 方法标签:', methods.most_common(8))
print('\n->', OUT)
