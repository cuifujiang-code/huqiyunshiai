-- 062 纠错语料飞轮（系统底层活物化 · 任务三）
-- 记录真实用户对 AI/编辑器产出的修正，作为未来私有模型微调的高质量语料。
-- 设计原则：
--   1. 静默写入：埋点失败绝不影响主业务；
--   2. 全维度标签：subject / grade_level / province 便于按学科、学段、地区筛选语料；
--   3. 增量导出：exported_at 为空的记录才进入下一期 JSONL 打包，避免重复训练。

CREATE TABLE IF NOT EXISTS user_corrections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL,                    -- 真实操作人（后端从 token 取，不信前端）
  action_type    text NOT NULL,                    -- geometry_redraw / formula_edit /
                                                   -- plan_reject / plan_regenerate / question_fix
  before_content text,                             -- 修正前内容（LaTeX / GGB XML / 规划摘要 JSON）
  after_content  text,                             -- 修正后内容
  reason         text,                             -- 用户填写的驳回/修改原因（最有价值的监督信号）
  subject        text NOT NULL DEFAULT '数学',      -- 学科：数学/物理/化学/语文/…
  grade_level    text NOT NULL DEFAULT '高中',      -- 学段：小学/初中/高中
  province       text NOT NULL DEFAULT '浙江',      -- 地区：浙江/江苏/全国
  context_type   text,                             -- handout_document / study_plan / question
  context_id     text,                             -- 关联文档或规划 id（文本兼容 uuid 与临时 id）
  metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,
  exported_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_corrections_user_time ON user_corrections(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_corrections_action ON user_corrections(action_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_corrections_subject ON user_corrections(subject, grade_level, province);
CREATE INDEX IF NOT EXISTS idx_corrections_unexported ON user_corrections(exported_at, created_at)
  WHERE exported_at IS NULL;
