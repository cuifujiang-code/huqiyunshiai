-- 064_question_figures.sql
-- 题目图形资产模型：一题可多图，图形必须是「结构化描述 + 图片资产」双轨，
-- 支持重绘、校验、版本化、状态流转。组卷只输出 approved。
--
-- 设计要点（对应治理方案）：
--   type        geometry/function/chart/table/photo/formula/unknown
--   source      docx_extract/pdf_extract/redraw/manual
--   status      pending → approved / rejected；missing 表示依赖图形但无任何资产
--   spec        结构化图形描述（可用于确定性重绘，见 ggbTextbookFigure / 自研渲染器）
--   confidence  0~1，低于 0.85 进入人工补图工作台
--   issues      质检问题清单（如「疑似公式图」「多图合并」「bbox 越界」）
--   page/bbox   源文件中的位置，便于回溯与二次裁剪

CREATE TABLE IF NOT EXISTS question_figures (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id    uuid NOT NULL,
  seq            int  NOT NULL DEFAULT 1,          -- 同一题内第几张图
  type           text NOT NULL DEFAULT 'unknown',
  source         text NOT NULL DEFAULT 'unknown',
  status         text NOT NULL DEFAULT 'pending',
  spec           jsonb,
  confidence     numeric(4, 3) NOT NULL DEFAULT 0,
  issues         jsonb NOT NULL DEFAULT '[]'::jsonb,
  image_url      text,
  source_file    text,                             -- 原始 DOCX/PDF 文件名
  page           int,
  bbox           jsonb,                            -- [x0, y0, x1, y1]
  width          int,
  height         int,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT question_figures_status_chk
    CHECK (status IN ('pending', 'approved', 'rejected', 'missing')),
  CONSTRAINT question_figures_type_chk
    CHECK (type IN ('geometry', 'function', 'chart', 'table', 'photo', 'formula', 'unknown')),
  CONSTRAINT question_figures_source_chk
    CHECK (source IN ('docx_extract', 'pdf_extract', 'redraw', 'manual', 'unknown'))
);

CREATE INDEX IF NOT EXISTS idx_question_figures_qid ON question_figures (question_id);
CREATE INDEX IF NOT EXISTS idx_question_figures_status ON question_figures (status);
CREATE INDEX IF NOT EXISTS idx_question_figures_conf ON question_figures (confidence);
-- 同一题同一序号只允许一条有效资产
CREATE UNIQUE INDEX IF NOT EXISTS uq_question_figures_qid_seq
  ON question_figures (question_id, seq)
  WHERE status <> 'rejected';

-- 依赖图形判定（与前端 questionVisualGuard.ts 同源，供 SQL 侧统计/门禁复用）
CREATE OR REPLACE FUNCTION question_needs_figure(content text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT
    content ~* '如图|下图所示|图中所示|如图所示'
    AND content !~* '函数图象|图象关于|的图象|图象是|图像关于|的图像|函数图像|图像是'
$$;

COMMENT ON TABLE question_figures IS '题目图形资产：一题多图，结构化 spec + 图片双轨，组卷只取 approved';
COMMENT ON COLUMN question_figures.spec IS '几何/函数结构化描述，可直接喂给确定性渲染器重绘';
COMMENT ON COLUMN question_figures.confidence IS '自动绑定/重绘置信度，<0.85 进人工补图工作台';
