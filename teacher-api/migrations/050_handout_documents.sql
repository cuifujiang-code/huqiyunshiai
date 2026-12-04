-- 050 · 教辅排版工作台文档与版本
-- 设计要点：
--   1) blocks_json 是唯一真相（Tiptap JSON，便于二次编辑）；blocks_html 只是渲染快照
--   2) 草稿 PATCH 不动 version；发布时事务内 version+1 并写版本表
--   3) source_question_ids 仅作溯源，永不回写 teacher_question_bank

CREATE TABLE IF NOT EXISTS handout_documents (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id           uuid NOT NULL,
  title                text NOT NULL DEFAULT '未命名讲义',
  template             text NOT NULL DEFAULT 'handout',   -- handout | exam
  blocks_json          jsonb NOT NULL DEFAULT '{}'::jsonb,
  blocks_html          text NOT NULL DEFAULT '',
  source_type          text NOT NULL DEFAULT 'manual',    -- manual | question_bank | textbook
  source_question_ids  uuid[] NOT NULL DEFAULT '{}',
  status               text NOT NULL DEFAULT 'draft',     -- draft | published | archived
  version              int  NOT NULL DEFAULT 1,
  published_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_handout_documents_teacher
  ON handout_documents (teacher_id, status, updated_at DESC);

CREATE TABLE IF NOT EXISTS handout_document_versions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id  uuid NOT NULL REFERENCES handout_documents(id) ON DELETE CASCADE,
  version      int  NOT NULL,
  title        text NOT NULL,
  template     text NOT NULL,
  blocks_json  jsonb NOT NULL,
  blocks_html  text NOT NULL DEFAULT '',
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version)
);

CREATE INDEX IF NOT EXISTS idx_handout_document_versions_doc
  ON handout_document_versions (document_id, version DESC);

-- updated_at 自动维护
CREATE OR REPLACE FUNCTION touch_handout_document_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_touch_handout_document ON handout_documents;
CREATE TRIGGER trg_touch_handout_document
  BEFORE UPDATE ON handout_documents
  FOR EACH ROW EXECUTE FUNCTION touch_handout_document_updated_at();
