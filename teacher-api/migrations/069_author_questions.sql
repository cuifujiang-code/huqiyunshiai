-- 069_author_questions.sql — 作者题库（生产）
-- 2026-12-05：author_questions 主表 + 幂等导入唯一键
CREATE TABLE IF NOT EXISTS author_questions (
  id           text PRIMARY KEY,
  source       text,
  stem         text NOT NULL,
  options      jsonb NOT NULL DEFAULT '[]'::jsonb,
  solution     text,
  review       text,
  answer       text,
  figure_path  text,
  topic        text,
  type         text,
  style_tag    text,
  content_hash text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS author_questions_content_hash_uidx
  ON author_questions (content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS author_questions_source_idx ON author_questions (source);
CREATE INDEX IF NOT EXISTS author_questions_topic_idx ON author_questions (topic);
CREATE INDEX IF NOT EXISTS author_questions_type_idx ON author_questions (type);
CREATE INDEX IF NOT EXISTS author_questions_style_tag_idx ON author_questions (style_tag);
