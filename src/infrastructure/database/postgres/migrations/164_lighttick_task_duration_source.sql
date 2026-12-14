-- G5a 计时来源：实际用时的来源标注（timer/manual/estimate）。
-- 无标注即 G5a 上线前的历史数据，读取侧归为「来源未知」(unknown)，不做数据回写。
ALTER TABLE zook_lighttick_tasks ADD COLUMN IF NOT EXISTS actual_duration_source TEXT;
ALTER TABLE zook_lighttick_tasks DROP CONSTRAINT IF EXISTS zook_lighttick_task_duration_source_check;
ALTER TABLE zook_lighttick_tasks ADD CONSTRAINT zook_lighttick_task_duration_source_check
  CHECK (actual_duration_source IS NULL OR actual_duration_source IN ('timer', 'manual', 'estimate'));
