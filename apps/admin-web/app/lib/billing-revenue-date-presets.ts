import dayjs, { type Dayjs } from 'dayjs';

export const BILLING_REVENUE_DATE_PRESETS = [
  { label: '近 1 周', amount: 1, unit: 'week' },
  { label: '近 2 周', amount: 2, unit: 'week' },
  { label: '近 1 个月', amount: 1, unit: 'month' },
  { label: '近 3 个月', amount: 3, unit: 'month' },
  { label: '近半年', amount: 6, unit: 'month' },
  { label: '近 1 年', amount: 1, unit: 'year' },
] as const;

export function billingRevenueDateRange(
  preset: (typeof BILLING_REVENUE_DATE_PRESETS)[number],
  now = new Date(),
): [Dayjs, Dayjs] {
  // The picker uses calendar dates. Seed it with the UTC date, regardless of the browser's time zone.
  const today = dayjs(now.toISOString().slice(0, 10));
  const endExclusive = today.add(1, 'day');
  return [endExclusive.subtract(preset.amount, preset.unit), today];
}
