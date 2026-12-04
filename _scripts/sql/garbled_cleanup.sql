-- 高置信乱码清洗（2026-11-30）
-- 只标记铁定异常，绝不误伤合法纯计算题/英语题/公式题：
--   A. QQ 浏览器水印块 {#{...}#} 污染
--   B. AI 幻觉乱码：c_0:10^7 类下标变量+长数字幂，且完全无汉字
-- 标记 is_dirty=true 后，questionFilterStore 自动从题库/组卷隐藏。
--
-- 用法：把下面的 :MODE 替换为 'dry' 看数量，或 'apply' 执行。
-- 预演：sudo -u postgres psql -d teacherapi -f garbled_cleanup.sql -v mode=dry

-- 预演：分别统计两类
SELECT 'watermark_block', count(*)::text FROM teacher_question_bank
  WHERE is_dirty = false AND content LIKE '%{#{%';
SELECT 'ai_hallucination', count(*)::text FROM teacher_question_bank
  WHERE is_dirty = false
    AND content !~ '[\u4e00-\u9fff]'
    AND content ~ '[a-z]_[0-9]'
    AND content ~ '[0-9]{3,}';

-- 执行标记（仅 apply 时手动运行这一段）
-- UPDATE teacher_question_bank SET is_dirty = true
-- WHERE is_dirty = false AND (
--   content LIKE '%{#{%'
--   OR (content !~ '[\u4e00-\u9fff]' AND content ~ '[a-z]_[0-9]' AND content ~ '[0-9]{3,}')
-- );
