-- 036: 教辅书自动生成 —— 中间态 TextbookDoc 落库
--
-- 背景：教辅书工坊走「异步任务（taskId + 轮询）」，AI 结构化产出的 TextbookDoc JSON
--   需要落库保存，供前端在线预览、人工核对（补答案/改解析）与二次导出 Word。
--   内存 Map 只存进度状态，真正的书稿内容以本表为准（PM2 重启不丢）。
--
-- 兼容双环境（延续 034 的结论）：
--   - 本地 PG 兼容层（teacherapi 角色，非表属主）→ 必须 permissive 策略，否则 INSERT 被 WITH CHECK 拒绝
--   - Supabase 云端（service_role）→ 本就绕过 RLS，permissive 无副作用
--   数据隔离由应用层 teacher_id 过滤保证。
--
-- 幂等：CREATE TABLE IF NOT EXISTS + DROP/CREATE POLICY，可重复执行。

CREATE TABLE IF NOT EXISTS public.textbook_docs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id TEXT NOT NULL UNIQUE,
  teacher_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '教辅讲义',
  subject TEXT NOT NULL DEFAULT '数学',
  grade TEXT NOT NULL DEFAULT '',
  -- 异步状态：pending → processing → success / failed
  status TEXT NOT NULL DEFAULT 'pending',
  stage TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  -- 源文件信息
  file_name TEXT NOT NULL DEFAULT '',
  source_type TEXT NOT NULL DEFAULT 'md',  -- md | docx
  -- 中间态与产物
  doc JSONB,               -- 完整 TextbookDoc（含 chapters / exercises / answerKey）
  markdown TEXT NOT NULL DEFAULT '',        -- docToFullMarkdown 序列化结果
  layout JSONB,            -- 8803 封面 + 目录布局
  docx_path TEXT NOT NULL DEFAULT '',      -- 生成的 Word 落盘路径（相对 storage）
  error TEXT,
  with_exercise_answers BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_textbook_docs_teacher_created
  ON public.textbook_docs (teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_textbook_docs_status
  ON public.textbook_docs (status, created_at DESC);

COMMENT ON TABLE public.textbook_docs IS '教辅书自动生成：异步任务中间态 TextbookDoc，供在线预览/核对/二次导出';
COMMENT ON COLUMN public.textbook_docs.doc IS '完整 TextbookDoc JSON；人工核对后的答案修订直接改此字段';
COMMENT ON COLUMN public.textbook_docs.docx_path IS '生成的 Word 文件磁盘路径，/download 接口据此读取';

ALTER TABLE public.textbook_docs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "deny_direct_textbook_docs" ON public.textbook_docs;
DROP POLICY IF EXISTS "allow_local_app_textbook_docs" ON public.textbook_docs;
CREATE POLICY "allow_local_app_textbook_docs"
  ON public.textbook_docs FOR ALL
  USING (true) WITH CHECK (true);

NOTIFY pgrst, 'reload schema';
