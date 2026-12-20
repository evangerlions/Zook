// Bounded counters. No I/O, account identifiers or payloads on the sync path.
const regions = ["CN", "GLOBAL", "UNKNOWN"];
const bucket = () => ({
  requests: 0,
  ok: 0,
  failures: 0,
  conflicts: 0,
  quota: 0,
  other: 0,
  ms: 0,
});
const since = new Date().toISOString();
const totals = regions.map(bucket);
export function countSync(region: string, status: unknown, elapsed: number) {
  const t = totals[regions.indexOf(region)];
  if (!t) return;
  t.requests++;
  t.ms += elapsed;
  if (status === "ok") t.ok++;
  else if (status === "error") t.failures++;
  else if (status === "conflict") t.conflicts++;
  else if (status === "OVER_QUOTA" || status === "BOOK_LIMIT") t.quota++;
  else t.other++;
}
export function health(region: string) {
  return { since, ...totals[regions.indexOf(region)] };
}
