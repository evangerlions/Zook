/**
 * G5b 投入分账：实际用时的逐笔来源累计。
 *
 * 口径（与 G5a 来源语义同批定死）：
 *   - 记账来源三分：timer（计时，唯一可标「实测」）、manual（手填）、estimate（按预估记）；
 *   - 读取侧多一档 unknown（来源未知）：G5b 上线前的旧账整笔归 unknown，不做回写；
 *   - 三栏展示口径：
 *       实际记录 ＝ timer＋manual＋unknown 的记账分钟（估算不冒充实测）；
 *       预估     ＝ 任务预估合计，另注「按预估记」（estimate 来源记账）；
 *       缺失     ＝ 无任何记账的任务（计数单列，不拿预估顶实际）。
 *
 * 存储不变量：各来源分钟之和恒等 actual_minutes（write 时归一化，差额归 unknown）。
 */

export type ActualMinutesWriteSource = "timer" | "manual" | "estimate";
export type ActualMinutesSource = ActualMinutesWriteSource | "unknown";
export type ActualMinutesBySource = Partial<Record<ActualMinutesSource, number>>;

const SOURCES: ActualMinutesSource[] = ["timer", "manual", "estimate", "unknown"];

function bucket(value: number | undefined): number {
  return Number.isInteger(value) && value! > 0 ? value! : 0;
}

export function breakdownTotal(bySource: ActualMinutesBySource | undefined): number {
  return SOURCES.reduce((sum, source) => sum + bucket(bySource?.[source]), 0);
}

/**
 * 归一化：返回与 actualMinutes 恒等的分账。
 * - 旧账（无分账记录）整笔归 unknown——G5a「来源未知」规则；
 * - 新账总和漂移时差额归 unknown 兜底（防御性，正常写入不触发）。
 */
export function normalizeBreakdown(
  bySource: ActualMinutesBySource | undefined,
  actualMinutes: number | undefined,
): ActualMinutesBySource | undefined {
  const total = actualMinutes === undefined ? 0 : actualMinutes;
  if (total <= 0) return undefined;
  if (!bySource || breakdownTotal(bySource) === 0) return { unknown: total };
  const diff = total - breakdownTotal(bySource);
  if (diff === 0) return bySource;
  const next: ActualMinutesBySource = { ...bySource };
  if (diff > 0) {
    next.unknown = bucket(next.unknown) + diff;
    return next;
  }
  // 超额（防御性）：先减非实测桶再减实测桶，保持总和恒等且不为负。
  let left = -diff;
  for (const candidate of ["estimate", "unknown", "manual", "timer"] as ActualMinutesSource[]) {
    const take = Math.min(bucket(next[candidate]), left);
    if (take > 0) {
      next[candidate] = bucket(next[candidate]) - take;
      left -= take;
    }
    if (left === 0) break;
  }
  return next;
}

/**
 * 一次记账增量落到来源桶。delta 可为负（总量口径改小），
 * 桶下限为 0；改小先减同源桶，再从 unknown 起向 estimate/manual/timer 匀。
 * 返回结果经 normalizeBreakdown 与实际合计对齐。
 */
export function applyActualDelta(
  previous: ActualMinutesBySource | undefined,
  writeSource: ActualMinutesWriteSource | undefined,
  delta: number | undefined,
  nextTotal: number | undefined,
): ActualMinutesBySource | undefined {
  const source = writeSource ?? "manual";
  const step = delta ?? 0;
  const next: ActualMinutesBySource = { ...previous };
  if (step > 0) {
    next[source] = bucket(next[source]) + step;
    return normalizeBreakdown(next, nextTotal);
  }
  if (step < 0) {
    let left = -step;
    for (const candidate of [source, "unknown", "estimate", "manual", "timer"] as ActualMinutesSource[]) {
      const available = bucket(next[candidate]);
      const take = Math.min(available, left);
      if (take > 0) {
        next[candidate] = available - take;
        left -= take;
      }
      if (left === 0) break;
    }
    return normalizeBreakdown(next, nextTotal);
  }
  return normalizeBreakdown(previous, nextTotal);
}

/** 三栏展示拆分：实际记录（计时/手填/来源未知）＋按预估记＋缺失判定。 */
export function effortSplits(bySource: ActualMinutesBySource | undefined, actualMinutes: number | undefined) {
  const normalized = normalizeBreakdown(bySource, actualMinutes) ?? {};
  return {
    timerMinutes: bucket(normalized.timer),
    manualMinutes: bucket(normalized.manual),
    unknownMinutes: bucket(normalized.unknown),
    carriedEstimateMinutes: bucket(normalized.estimate),
  };
}
