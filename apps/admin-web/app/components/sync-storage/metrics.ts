export type Usage = {
  bytes: number;
  active: number;
  activeBytes: number;
  deleted: number;
  chapters: number;
  fields: number;
  history: number;
  chat: number;
  trash: number;
  chapterCount: number;
  revisions: number;
  conflicts: number;
};
export type Row = {
  uid: string;
  book: string;
  details: Usage & {
    local?: boolean;
    accepted?: boolean;
    tier?: string;
    standalone?: number;
    expires?: string;
  };
};
export type Point = {
  at: string;
  physical: number;
  skipped?: number;
  bytes: number;
  users: number;
  books: number;
};
export type Snapshot = {
  at: string;
  total: Usage;
  users: number;
  accepted: number;
  local: number;
  skipped: number;
  overdue: number;
  overdueBytes: number;
  max: number;
  percentiles: (number | null)[];
  sizes: { name: string; data: number; indexes: number }[];
  overhead: number;
  updated: number;
  duration: number;
  limits: Record<string, number>;
  enabled: boolean;
  tiers: Record<
    string,
    { users: number; books: number; bytes: number; full: number; over: number }
  >;
};
export type Report = {
  latest: Snapshot | null;
  rows: Row[];
  next: string | null;
  trend: Point[];
  health?: {
    since: string;
    requests: number;
    ok: number;
    other: number;
    quota: number;
    conflicts: number;
    failures: number;
    ms: number;
  };
};
export function bytes(n: number | null | undefined) {
  if (n == null) return "—";
  const i = Math.min(4, Math.floor(Math.log2(Math.max(1, Math.abs(n))) / 10));
  return (
    (n / 1024 ** i).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) +
    " " +
    ["B", "KiB", "MiB", "GiB", "TiB"][i]
  );
}
export function averages(s: Pick<Snapshot, "total" | "users">) {
  const { active, activeBytes } = s.total;
  return {
    book: active ? activeBytes / active : null,
    user: s.users ? activeBytes / s.users : null,
    count: s.users ? (active / s.users).toFixed(2) : "—",
  };
}
export function period(points: Point[], days: number) {
  const keyed = new Map(points.map((p) => [p.at.slice(0, 10), p]));
  const end = Date.parse(points.at(-1)!.at);
  return Array.from({ length: days + 1 }, (_, i) => {
    const date = new Date(end - (days - i) * 86400000)
      .toISOString()
      .slice(0, 10);
    return { date, value: keyed.get(date) };
  });
}
