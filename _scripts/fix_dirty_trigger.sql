
CREATE OR REPLACE FUNCTION public.tg_guard_dirty_question() RETURNS trigger
LANGUAGE plpgsql AS $func$
DECLARE
  reason TEXT;
  cols TEXT;
BEGIN
  reason := concat_ws('；',
    CASE WHEN NEW.content ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)' THEN '题干含第三方平台标识' END,
    CASE WHEN NEW.analysis ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)' THEN '解析含第三方平台标识' END,
    CASE WHEN NEW.answer ~* '学科网|zxxk|21世纪教育网|21cnjy|菁优网|jyeoo|百度文库|wenku\.baidu|组卷网|zujuan|教习网|试卷第|shiti\.com|www\.(zxxk|zujuan|jyeoo|21cnjy|baidu|wenku)' THEN '答案含第三方平台标识' END
  );
  IF reason <> '' THEN
    -- 显式列名插入：避免 SELECT NEW.* 与归档表列数不一致
    INSERT INTO teacher_question_bank_invalid (id, teacher_id, subject, grade, knowledge_point,
      question_type, difficulty, content, options, answer, analysis, source, tags, visibility,
      source_type, topic_tag, search_text, latex_blocks, content_md5, is_invalid,
      created_at, updated_at, invalid_reason, archived_at)
    VALUES (NEW.id, NEW.teacher_id, NEW.subject, NEW.grade, NEW.knowledge_point,
      NEW.question_type, NEW.difficulty, NEW.content, NEW.options, NEW.answer, NEW.analysis,
      NEW.source, NEW.tags, NEW.visibility, NEW.source_type, NEW.topic_tag, NEW.search_text,
      NEW.latex_blocks, NEW.content_md5, NEW.is_invalid,
      NEW.created_at, NEW.updated_at, reason, NOW())
    ON CONFLICT (id) DO NOTHING;
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$func$;
