import type { LightTickRepository } from "./lighttick.repository.ts";
import type { LightTickOwner, LightTickRecordRow, LightTickTaskRow, LightTickReflectionRow } from "./lighttick.types.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { effortSplits, normalizeBreakdown, type ActualMinutesBySource } from "./lighttick-effort-breakdown.ts";
import type { GrowthEffortSummary } from "./growth/lighttick-growth.service.ts";
import { taskAwaitingExternalInput, taskExecutionProgressData, taskHasTransferredRemainingWork } from "./lighttick-task-progress.ts";

/**
 * Phase 1: Weekly review aggregation.
 *
 * Aggregates records, tasks, reflections and reviews within a given week
 * (Monday–Sunday). Returns a snapshot with stats and source items.
 * Past weeks are frozen at the boundary instant; future weeks are rejected.
 */

export interface WeeklyRecordSummary {
  id: string;
  title: string;
  record_date: string;
  prompt_kind: string;
  tags: string[];
}

export interface WeeklyTaskSummary {
  id: string;
  title: string;
  status: string;
  completed_at?: string;
  estimated_minutes: number | null;
  actual_duration_minutes?: number;
  /** G5b 投入分账：逐笔来源累计（与 actual_duration_minutes 恒等）；旧账缺省按「来源未知」入账。 */
  actual_minutes_by_source?: ActualMinutesBySource;
  execution_progress?: ReturnType<typeof taskExecutionProgressData>;
}

export interface WeeklyReflectionSummary {
  id: string;
  content: string;
  created_at: string;
}

export interface WeeklyStats {
  record_count: number;
  task_completed_count: number;
  task_pending_count: number;
  reflection_count: number;
  action_days: number;
  loop_days: number;
  /** G5b 投入分账三栏（本周完成任务口径）：实际记录（计时/手填/来源未知）＋预估（含按预估记）＋缺失。 */
  effort: GrowthEffortSummary;
}

/** L3：周复盘引用的足迹计数，口径与足迹提案转变一致（可按同周窗口下钻到足迹）。 */
export interface WeeklyFootprintSummary {
  ai_generated: number;
  accepted: number;
  undone: number;
}

export interface WeeklyReviewResult {
  week_start: string;
  week_end: string;
  as_of: string;
  is_partial: boolean;
  stats: WeeklyStats;
  footprint_summary: WeeklyFootprintSummary;
  records: WeeklyRecordSummary[];
  tasks: WeeklyTaskSummary[];
  reflections: WeeklyReflectionSummary[];
  timezone: string;
}

export class LightTickRhythmWeeklyService {
  constructor(private readonly repository: LightTickRepository, private readonly clock = () => new Date()) {}

  async get(owner: LightTickOwner, weekStart: string): Promise<WeeklyReviewResult> {
    const start = parseMonday(weekStart);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    const endStr = toIsoDate(end);
    const now = this.clock();
    const nowStr = toIsoDate(now);

    if (start > now) {
      throw new ApplicationError(422, "REQ_FIELD_INVALID", "未来周尚无回顾。");
    }

    const profile = await this.repository.getProfile(owner);
    const timezone = profile?.timezone ?? "UTC";

    // Gather all records, tasks, reflections within the week
    const allRecords = await this.repository.listRecords(owner);
    const allTasks = await this.repository.listTasks(owner);
    const allReflections = await this.repository.listReflections(owner);

    const weekRecords = allRecords.filter(r => {
      const d = r.payload.record_date;
      return d >= weekStart && d <= endStr;
    });

    const weekTasks = allTasks.filter(t => {
      const scheduled = t.scheduledFor ?? t.createdAt.slice(0, 10);
      return scheduled >= weekStart && scheduled <= endStr;
    });

    const weekReflections = allReflections.filter(r => {
      const d = r.createdAt.slice(0, 10);
      return d >= weekStart && d <= endStr;
    });

    const completedTasks = weekTasks.filter(t => t.status === "completed" && !taskHasTransferredRemainingWork(t));
    const pendingTasks = weekTasks.filter(t => (t.status === "pending" || t.status === "in_progress") &&
      !taskAwaitingExternalInput(t) && !taskHasTransferredRemainingWork(t));

    // Count action days (days with at least one record or completed task)
    const recordDays = new Set(weekRecords.map(r => r.payload.record_date));
    const taskDays = new Set(completedTasks.map(t => (t.scheduledFor ?? t.createdAt).slice(0, 10)));
    const actionDays = new Set([...recordDays, ...taskDays]);

    // Count loop days (days with both action and reflection)
    const reflectionDays = new Set(weekReflections.map(r => r.createdAt.slice(0, 10)));
    const loopDays = new Set([...actionDays].filter(d => reflectionDays.has(d)));

    const isPartial = end > now;
    const asOf = isPartial ? nowStr : endStr;

    // L3：周区间＝用户时区的 [周一 00:00, 下周一 00:00)，与 Web 足迹按本地日 from/to 下钻的窗口一致
    const { fromIso, toIso } = weeklyFootprintWindow(weekStart, timezone);
    const footprintSummary = await this.repository.weeklyProposalSummary(owner, fromIso, toIso);

    return {
      week_start: weekStart,
      week_end: endStr,
      as_of: asOf,
      is_partial: isPartial,
      timezone,
      footprint_summary: {
        ai_generated: footprintSummary.ai_generated,
        accepted: footprintSummary.accepted,
        undone: footprintSummary.undone,
      },
      stats: {
        record_count: weekRecords.length,
        task_completed_count: completedTasks.length,
        task_pending_count: pendingTasks.length,
        reflection_count: weekReflections.length,
        action_days: actionDays.size,
        loop_days: loopDays.size,
        // G5b 三栏（本周完成任务）：实际记录按逐笔来源分桶（旧账归来源未知），预估独立（含按预估记），缺失单列。
        effort: completedTasks.reduce<GrowthEffortSummary>((effort, t) => {
          const splits = effortSplits(t.actualMinutesBySource, t.actualMinutes);
          effort.timer_minutes += splits.timerMinutes;
          effort.manual_minutes += splits.manualMinutes;
          effort.unknown_minutes += splits.unknownMinutes;
          effort.carried_estimate_minutes += splits.carriedEstimateMinutes;
          effort.recorded_minutes += splits.timerMinutes + splits.manualMinutes + splits.unknownMinutes;
          effort.estimated_minutes += t.estimatedMinutes ?? 0;
          if (t.actualMinutes === undefined || t.actualMinutes === null) effort.unrecorded_tasks += 1;
          return effort;
        }, { recorded_minutes: 0, timer_minutes: 0, manual_minutes: 0, unknown_minutes: 0,
          carried_estimate_minutes: 0, estimated_minutes: 0, unrecorded_tasks: 0 }),
      },
      records: weekRecords.map(r => ({
        id: r.id,
        title: r.payload.raw_text.split("\n")[0].slice(0, 200) || "Record",
        record_date: r.payload.record_date,
        prompt_kind: r.payload.prompt_kind,
        tags: r.payload.tags,
      })),
      tasks: weekTasks.map(t => {
        const executionProgress = taskExecutionProgressData(t.executionProgress);
        return {
          id: t.id,
          title: t.title,
          status: t.status,
          completed_at: t.completedAt,
          estimated_minutes: t.estimatedMinutes,
          ...(executionProgress ? { execution_progress: executionProgress } : {}),
          ...(typeof t.actualMinutes === "number" ? {
            actual_duration_minutes: t.actualMinutes,
            // G5b：逐笔来源累计；旧账无分账记录按 G5a「来源未知」规则入账。
            actual_minutes_by_source: normalizeBreakdown(t.actualMinutesBySource, t.actualMinutes),
          } : {}),
        };
      }),
      reflections: weekReflections.map(r => ({
        id: r.id,
        content: r.content?.slice(0, 500) ?? "",
        created_at: r.createdAt,
      })),
    };
  }
}

function parseMonday(weekStart: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) {
    throw new ApplicationError(400, "REQ_FIELD_INVALID", "week_start must be YYYY-MM-DD.");
  }
  const d = new Date(weekStart + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) {
    throw new ApplicationError(400, "REQ_FIELD_INVALID", "week_start is not a valid date.");
  }
  // Must be Monday
  if (d.getUTCDay() !== 1) {
    throw new ApplicationError(422, "REQ_FIELD_INVALID", "请选择周一作为周起始日期。");
  }
  return d;
}

function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** 周复盘足迹计数窗口：weekStart 当地 00:00 至下周一当地 00:00，换算为 UTC 时刻。非法时区回退 UTC。 */
export function weeklyFootprintWindow(weekStart: string, timezone: string): { fromIso: string; toIso: string } {
  const nextMonday = new Date(Date.parse(`${weekStart}T00:00:00.000Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
  try {
    return {
      fromIso: zonedMidnightUtc(weekStart, timezone).toISOString(),
      toIso: zonedMidnightUtc(nextMonday, timezone).toISOString(),
    };
  } catch {
    return {
      fromIso: `${weekStart}T00:00:00.000Z`,
      toIso: `${nextMonday}T00:00:00.000Z`,
    };
  }
}

function zonedMidnightUtc(date: string, timezone: string): Date {
  const target = Date.parse(`${date}T00:00:00.000Z`);
  let instant = target;
  // 两次迭代足以收敛 DST 切换点（首次用目标时刻偏移，第二次用校正后偏移）
  for (let i = 0; i < 2; i += 1) instant = target - timezoneOffsetMs(new Date(instant), timezone);
  return new Date(instant);
}

function timezoneOffsetMs(instant: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(instant);
  const value = (type: string) => Number(parts.find(part => part.type === type)?.value ?? 0);
  const wall = Date.UTC(value("year"), value("month") - 1, value("day"), value("hour"), value("minute"), value("second"));
  return wall - Math.floor(instant.getTime() / 1000) * 1000;
}
