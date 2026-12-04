-- 035: 错题本「变式重练 / 消灭错题」支撑字段
--
-- 背景：错题本原只支持查看（032），新增「举一反三」变式练习后需要记录：
--   - 该错题是否已被学生通过变式题验证掌握（mastered_at 非空 = 已掌握）
--   - 变式练习痕迹（练习时间、本次是否答对），用于后续复习算法与统计
--
-- RLS 已在 034 调整为 allow_local_app_mistake_book（USING true / WITH CHECK true），
-- 本迁移仅加列与索引，不改策略。

ALTER TABLE public.student_mistake_book
  ADD COLUMN IF NOT EXISTS mastered_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS variant_practiced_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS variant_correct BOOLEAN;

COMMENT ON COLUMN public.student_mistake_book.mastered_at IS '掌握时间；非空表示该错题已通过变式练习验证掌握';
COMMENT ON COLUMN public.student_mistake_book.variant_practiced_at IS '最近一次变式练习时间';
COMMENT ON COLUMN public.student_mistake_book.variant_correct IS '最近一次变式练习是否答对';

-- 按「未掌握错题」查询的常用索引（学生端默认只看未掌握）
CREATE INDEX IF NOT EXISTS idx_mistake_book_user_mastered
  ON public.student_mistake_book (user_id, mastered_at);

NOTIFY pgrst, 'reload schema';
