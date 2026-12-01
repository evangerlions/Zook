CREATE INDEX IF NOT EXISTS zook_lighttick_routine_sessions_due
  ON zook_lighttick_planning_sessions ((payload#>>'{routineSchedule,next_week}'), id)
  WHERE payload#>>'{routineSchedule,paused}' = 'false';
