-- 032: 学生错题本 —— 试卷批改后自动归集错题（诊断报告 → 错题本闭环）
-- 数据源：paperAnalysisService Step1 校验通过后的逐题 rows + 题干 stem 透传
-- 写入方式：服务端 service_role 绕过 RLS（与 student_photo_search_history 同范式）

CREATE TABLE IF NOT EXISTS public.student_mistake_book (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  exam_name TEXT NOT NULL DEFAULT '',
  exam_date TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '数学',
  grade TEXT NOT NULL DEFAULT '',
  question_no TEXT NOT NULL DEFAULT '',
  question_type TEXT NOT NULL DEFAULT '',
  -- 题干：优先取自引擎上游 questions[].stem，缺失时 fallback「题干缺失」或图片 URL
  stem TEXT NOT NULL DEFAULT '题干缺失',
  stem_image_url TEXT,
  standard_answer TEXT NOT NULL DEFAULT '',
  student_answer TEXT NOT NULL DEFAULT '',
  error_type TEXT NOT NULL DEFAULT '',
  error_type_name TEXT NOT NULL DEFAULT '',
  error_reason TEXT NOT NULL DEFAULT '',
  knowledge_point TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  full_score NUMERIC NOT NULL DEFAULT 0,
  score NUMERIC NOT NULL DEFAULT 0,
  lost_score NUMERIC NOT NULL DEFAULT 0,
  -- 去重键：同一学生同一试卷同一题号只保留一条（重复分析时更新而非堆叠）
  dedupe_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_mistake_book_user_created
  ON public.student_mistake_book (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mistake_book_user_subject
  ON public.student_mistake_book (user_id, subject, knowledge_point);
CREATE INDEX IF NOT EXISTS idx_mistake_book_user_kp
  ON public.student_mistake_book (user_id, knowledge_point);

COMMENT ON TABLE public.student_mistake_book IS '学生错题本：试卷批改诊断后按题归集，供错题复习与知识点薄弱分析';
COMMENT ON COLUMN public.student_mistake_book.dedupe_key IS '去重键 = 试卷名| exam_date |题号，重复分析同一卷时覆盖更新';
COMMENT ON COLUMN public.student_mistake_book.stem IS '题干文本；上游未解析出题干时 fallback 为「题干缺失」';

ALTER TABLE public.student_mistake_book ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "deny_direct_mistake_book" ON public.student_mistake_book;
CREATE POLICY "deny_direct_mistake_book"
  ON public.student_mistake_book FOR ALL USING (false) WITH CHECK (false);

NOTIFY pgrst, 'reload schema';
