-- 034: 修复 payment_orders / student_mistake_book 的 RLS 写入冲突
--
-- 背景（2026-11-19 生产实测）：
--   032/033 迁移给这两张表建了 deny 策略（USING false / WITH CHECK false），
--   该设计假设「服务端用 Supabase service_role 绕过 RLS」。
--   但生产服务器 DB_BACKEND=local，走自建 pg 兼容层 supabaseLocal.js，
--   用普通角色 teacherapi（非表属主 postgres）直接 INSERT，没有 service_role 绕过，
--   于是被 WITH CHECK(false) 拒绝：
--     new row violates row-level security policy for table "payment_orders"
--   结果：支付订单与错题本均无法真实落库，只能内存降级 / 写入失败。
--
-- 修复：把这两张表的策略从 deny 改为 permissive，允许服务端应用层写入。
--   安全边界：这两张表只通过后端 service 层访问（前端无直连 DB 的 anon key），
--   数据隔离由应用层的 user_id 过滤保证，RLS 在此场景下不应阻断服务端写入。
--
-- 兼容双环境：
--   - 本地 PG 兼容层（teacherapi 角色）：permissive 策略放行写入 ✅
--   - Supabase 云端（service_role）：本就绕过 RLS，permissive 策略无副作用 ✅
--   （不指定 TO 角色 = 对所有角色生效；如需更严格可改为 TO teacherapi, service_role）
--
-- 幂等：DROP POLICY IF EXISTS + CREATE POLICY，可重复执行。

-- ============ payment_orders ============
DROP POLICY IF EXISTS "deny_direct_payment_orders" ON public.payment_orders;
DROP POLICY IF EXISTS "allow_local_app_payment_orders" ON public.payment_orders;
CREATE POLICY "allow_local_app_payment_orders"
  ON public.payment_orders FOR ALL
  USING (true) WITH CHECK (true);

-- ============ student_mistake_book ============
DROP POLICY IF EXISTS "deny_direct_mistake_book" ON public.student_mistake_book;
DROP POLICY IF EXISTS "allow_local_app_mistake_book" ON public.student_mistake_book;
CREATE POLICY "allow_local_app_mistake_book"
  ON public.student_mistake_book FOR ALL
  USING (true) WITH CHECK (true);

-- 验证注释：执行后应看到两张表的策略 USING=true / WITH CHECK=true
--   SELECT c.relname, p.polname, pg_get_expr(p.polqual,p.polrelid) use_expr,
--          pg_get_expr(p.polwithcheck,p.polrelid) chk_expr
--   FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
--   WHERE c.relname IN ('payment_orders','student_mistake_book');
