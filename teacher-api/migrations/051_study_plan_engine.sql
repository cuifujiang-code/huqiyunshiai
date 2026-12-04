-- 051 · 学涯规划引擎（家长端路线图）
-- 三张核心表：学生档案 / 学涯规划 / 阶段任务节点
-- 原则：jsonb 承载多态配置，状态机驱动预警，补救节点可溯源

-- ① 学生档案
CREATE TABLE IF NOT EXISTS student_profiles (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_user_id      uuid,
  parent_user_id       uuid,
  teacher_id           uuid,                    -- 归属老师（机构/私教场景）

  name                 text NOT NULL,
  grade                text NOT NULL DEFAULT '高一',
  region               text NOT NULL DEFAULT '浙江',
  school               text,

  -- 选科倾向
  subject_plan         jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- {"first_choice":["物理","化学"],"second_choice":["生物"],"confirmed":false}

  -- 目标院校（多档）
  target_colleges      jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- [{"university":"浙江大学","major":"计算机","score_target":680,"tier":"reach"}]

  -- 家庭条件（决定辅导形式）
  family_context       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- {"budget_monthly":3000,"budget_total":60000,"parent_availability":"周末","boarding":false}

  -- 主观状态（1-5 分，供 AI 调参）
  subjective_state     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- {"anxiety_level":4,"motivation":3,"self_discipline":2,"study_hours_week":12,"sleep_hours":6.5}

  -- 学情基线
  academic_baseline    jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- {"total_score":46,"by_subject":{"数学":46,"物理":38},"weak_topics":["函数单调性"]}

  risk_flags           text[] NOT NULL DEFAULT '{}',
  profile_completeness int NOT NULL DEFAULT 0,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_student_profiles_teacher
  ON student_profiles (teacher_id, updated_at DESC);

-- ② 学涯规划主表
CREATE TABLE IF NOT EXISTS study_plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id      uuid NOT NULL REFERENCES student_profiles(id) ON DELETE CASCADE,

  plan_type       text NOT NULL DEFAULT 'score',   -- subject | score | admission
  title           text NOT NULL,

  -- 目标（可量化）
  target          jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- {"metric":"数学总分","from":46,"to":90,"deadline":"2027-01-20",
  --  "milestones":[{"at":"2026-09","value":65}]}

  -- 生成时的约束快照（profile 后续变化不影响历史规划口径）
  constraints     jsonb NOT NULL DEFAULT '{}'::jsonb,

  roadmap_summary text,
  strategy_note   text,

  status          text NOT NULL DEFAULT 'draft',   -- draft | active | archived | completed
  version         int NOT NULL DEFAULT 1,

  generated_by    text DEFAULT 'ai',               -- ai | teacher | hybrid | mock
  ai_model        text,
  reviewed_by     uuid,
  reviewed_at     timestamptz,

  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_study_plans_student
  ON study_plans (student_id, status, updated_at DESC);

-- 同一学生只允许一份 active
CREATE UNIQUE INDEX IF NOT EXISTS uniq_active_plan
  ON study_plans (student_id) WHERE status = 'active';

-- ③ 阶段任务节点（树形）
CREATE TABLE IF NOT EXISTS plan_nodes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id            uuid NOT NULL REFERENCES study_plans(id) ON DELETE CASCADE,
  parent_id          uuid REFERENCES plan_nodes(id) ON DELETE CASCADE,

  node_type          text NOT NULL DEFAULT 'task',  -- phase | goal | task | checkpoint | remedy
  title              text NOT NULL,
  description        text,

  period_start       date NOT NULL,
  period_end         date NOT NULL,
  granularity        text NOT NULL DEFAULT 'week',  -- week | day | month

  metric             jsonb,
  -- {"name":"函数专项正确率","target":0.8,"current":0.55,"unit":"ratio"}

  linked_materials   jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- [{"type":"handout","id":"...","title":"函数单调性精讲"}]

  delivery_mode      text,                          -- self_study | group_class | one_on_one | ai_tutor

  status             text NOT NULL DEFAULT 'pending', -- pending|active|at_risk|achieved|failed
  risk_level         text NOT NULL DEFAULT 'green',   -- green|yellow|red
  risk_reason        text,

  remedy_for         uuid REFERENCES plan_nodes(id),
  triggered_at       timestamptz,

  visible_to_parent  boolean NOT NULL DEFAULT true,
  sort_order         int NOT NULL DEFAULT 0,

  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_plan_nodes_plan
  ON plan_nodes (plan_id, period_start, sort_order);
CREATE INDEX IF NOT EXISTS idx_plan_nodes_status
  ON plan_nodes (status, risk_level);

-- ④ 预警阈值（可配，不写死）
CREATE TABLE IF NOT EXISTS plan_risk_rules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id      uuid REFERENCES study_plans(id) ON DELETE CASCADE,
  metric_name  text,
  yellow_below numeric NOT NULL DEFAULT 0.7,
  red_below    numeric NOT NULL DEFAULT 0.5,
  lookback_days int NOT NULL DEFAULT 7,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- updated_at 自动维护
CREATE OR REPLACE FUNCTION touch_study_plan_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_touch_student_profiles ON student_profiles;
CREATE TRIGGER trg_touch_student_profiles
  BEFORE UPDATE ON student_profiles
  FOR EACH ROW EXECUTE FUNCTION touch_study_plan_updated_at();

DROP TRIGGER IF EXISTS trg_touch_study_plans ON study_plans;
CREATE TRIGGER trg_touch_study_plans
  BEFORE UPDATE ON study_plans
  FOR EACH ROW EXECUTE FUNCTION touch_study_plan_updated_at();

DROP TRIGGER IF EXISTS trg_touch_plan_nodes ON plan_nodes;
CREATE TRIGGER trg_touch_plan_nodes
  BEFORE UPDATE ON plan_nodes
  FOR EACH ROW EXECUTE FUNCTION touch_study_plan_updated_at();
