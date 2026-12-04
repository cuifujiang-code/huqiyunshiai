from pathlib import Path
P = Path('/var/teacher-api/server.js')
s = P.read_text(encoding='utf-8')
old = "detail: { topics: b.topics || [], advice: b.advice || '', questionCount: b.questionCount || 0 },"
new = "detail: { topics: b.topics || [], advice: b.advice || '', questionCount: b.questionCount || 0, questions: b.questions || [] },"
if old in s:
    s = s.replace(old, new, 1)
    P.write_text(s, encoding='utf-8')
    print('FIXED')
else:
    print('NOT_FOUND')
