-- 033: 支付订单骨架 —— 会员套餐购买订单（状态机 + 支付回调）
-- ⚠️ 当前为抽象骨架：尚未接真实收银台（微信/支付宝需企业资质、商户号、证书）。
--    TODO(真实网关)：接入后新增 channel / out_trade_no / prepay_id / 验签字段。
-- 状态机：pending(待支付) → paid(已支付) / cancelled(已取消) / failed(支付失败)

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'student',
  amount_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'CNY',
  -- 支付方式：wechat / alipay（预留 alipay）
  channel TEXT NOT NULL DEFAULT 'wechat',
  -- 状态机：pending / paid / cancelled / failed
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'cancelled', 'failed')),
  -- 业务流水号（对外展示 / 幂等键）
  order_no TEXT NOT NULL,
  -- TODO(真实网关): 第三方交易号 out_trade_no / 预支付 prepay_id / 支付回调验签原文
  provider_trade_no TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (order_no)
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_user_created
  ON public.payment_orders (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payment_orders_status
  ON public.payment_orders (status, created_at DESC);

COMMENT ON TABLE public.payment_orders IS '会员购买订单（骨架）；状态机 pending→paid/cancelled/failed，支付回调幂等更新';
COMMENT ON COLUMN public.payment_orders.status IS '订单状态：pending 待支付 / paid 已支付 / cancelled 已取消 / failed 支付失败';
COMMENT ON COLUMN public.payment_orders.order_no IS '业务订单号，回调幂等键';

ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "deny_direct_payment_orders" ON public.payment_orders;
CREATE POLICY "deny_direct_payment_orders"
  ON public.payment_orders FOR ALL USING (false) WITH CHECK (false);

NOTIFY pgrst, 'reload schema';
