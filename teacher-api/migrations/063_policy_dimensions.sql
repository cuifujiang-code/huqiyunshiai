-- 063 政策知识库全维度抽象（全学段 / 全科 / 全国）
-- 目标：policy_knowledge 不再绑定「浙江 · 高中 · 数学」。
--   province    浙江 / 江苏 / 全国（全国条目对所有地区生效）
--   grade_level 高中 / 初中 / 小学（默认高中，向后兼容存量数据）
--   subject     不限 / 物理 / 化学 / 物理+化学 / 语文 / …（学科维度）
-- required_subjects 仍保留精确数组，供代码级硬校验使用；subject 是检索标签。

ALTER TABLE policy_knowledge
  ADD COLUMN IF NOT EXISTS grade_level text NOT NULL DEFAULT '高中';
ALTER TABLE policy_knowledge
  ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '不限';

-- 通用规则/通用选科限制对所有省份生效
UPDATE policy_knowledge
   SET province = '全国'
 WHERE category IN ('general_rule', 'general_requirement') AND province = '浙江';

CREATE INDEX IF NOT EXISTS idx_policy_dims
  ON policy_knowledge(province, grade_level, subject, category);
CREATE INDEX IF NOT EXISTS idx_policy_grade ON policy_knowledge(grade_level);
CREATE INDEX IF NOT EXISTS idx_policy_subject_label ON policy_knowledge(subject);

-- 校验日志同样带维度，便于回溯「哪个省/学段/学科的哪条规则触发了重写」
ALTER TABLE policy_validation_log
  ADD COLUMN IF NOT EXISTS province text NOT NULL DEFAULT '浙江';
ALTER TABLE policy_validation_log
  ADD COLUMN IF NOT EXISTS grade_level text NOT NULL DEFAULT '高中';
ALTER TABLE policy_validation_log
  ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '不限';
