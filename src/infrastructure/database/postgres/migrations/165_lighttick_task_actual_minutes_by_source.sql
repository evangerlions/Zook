-- G5b 投入分账：实际用时按逐笔来源累计（timer/manual/estimate/unknown），
-- 与 actual_minutes 同步维护且总和恒等。NULL 表示 G5b 上线前的旧账，
-- 读取按 G5a「来源未知」规则入账（整个实际用时归 unknown），不做数据回写。
ALTER TABLE zook_lighttick_tasks ADD COLUMN IF NOT EXISTS actual_minutes_by_source JSONB;
