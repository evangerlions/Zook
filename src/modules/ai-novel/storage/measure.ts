// Aggregate inside PostgreSQL. No manuscript, title or dialogue leaves the database.
// The owner is pinned by the worker's short REPEATABLE READ transaction.
export const measure = `
WITH revisions AS (
 SELECT book, object_id, seq, data->>'kind' kind,data->>'resolved' resolved,
   octet_length(data::text) n,
   row_number() OVER(PARTITION BY book,generation,object_id ORDER BY seq DESC) rn
 FROM zook_ainovel_sync_changes WHERE owner=$1
), changes AS (
 SELECT book, sum(n) changes, count(*) revisions,
   sum(n) FILTER(WHERE rn=1 AND kind='saveChapter') chapters,
   count(*) FILTER(WHERE rn=1 AND kind='saveChapter') chapter_count,
   sum(n) FILTER(WHERE rn=1 AND kind IN ('enroll','patchFields')) fields,
   count(*) FILTER(WHERE kind='conflict') - count(DISTINCT resolved) conflicts
 FROM revisions GROUP BY book
), dialogues AS (
 SELECT coalesce(book,'') book,sum(octet_length(snapshot::text)) chat
 FROM zook_ainovel_sync_dialogues WHERE owner=$1 GROUP BY 1
)
SELECT coalesce(b.book,d.book) book,b.active,b.expires_at,
  c.chapters,c.chapter_count,c.fields,c.revisions,c.changes,c.conflicts,d.chat
 FROM (SELECT * FROM zook_ainovel_sync_books WHERE owner=$1) b
 FULL JOIN dialogues d USING(book)
 LEFT JOIN changes c ON c.book=b.book
 ORDER BY 1 LIMIT 2001`;

export const empty = () => ({
  bytes: 0,
  chapters: 0,
  fields: 0,
  history: 0,
  chat: 0,
  trash: 0,
  conflicts: 0,
  chapterCount: 0,
  revisions: 0,
  active: 0,
  activeBytes: 0,
  deleted: 0,
});
export type Usage = ReturnType<typeof empty>;
export function add(to: Usage, from: Usage) {
  for (const key of Object.keys(empty()) as (keyof Usage)[])
    to[key] += from[key];
}
export function usage(row: Record<string, unknown>) {
  const u = empty();
  u.bytes = Number(row.changes ?? 0) + Number(row.chat ?? 0);
  u.revisions = Number(row.revisions ?? 0);
  if (row.expires_at) {
    u.deleted = 1;
    u.trash = u.bytes;
  } else {
    if (row.active) {
      u.active = 1;
      u.activeBytes = u.bytes;
      u.chapters = Number(row.chapters ?? 0);
      u.fields = Number(row.fields ?? 0);
      u.chapterCount = Number(row.chapter_count ?? 0);
      u.conflicts = Number(row.conflicts ?? 0);
    }
    u.chat = Number(row.chat ?? 0);
    u.history = u.bytes - u.chapters - u.fields - u.chat;
  }
  return u;
}

export type Account = Usage & {
  signature: string;
  local: boolean;
  tier: string;
  accepted: boolean;
  standalone: number;
};
export class Summary {
  total = empty();
  users = 0;
  local = 0;
  accepted = 0;
  overdue = 0;
  overdueBytes = 0;
  max = 0;
  tiers: Record<
    string,
    { users: number; books: number; bytes: number; full: number; over: number }
  > = {};
  // Fixed memory, including on databases with many millions of books.
  private bins = new Map<number, number>();
  include(a: Account, limits: Record<string, number>) {
    add(this.total, a);
    if (a.local) this.local++;
    if (a.accepted) this.accepted++;
    if (!a.active) return;
    this.users++;
    const t = (this.tiers[a.tier] ??= {
      users: 0,
      books: 0,
      bytes: 0,
      full: 0,
      over: 0,
    });
    t.users++;
    t.books += a.active;
    t.bytes += a.bytes;
    if (a.active === limits[a.tier]) t.full++;
    if (a.active > limits[a.tier]) t.over++;
  }
  book(b: Usage & { expires?: string }, now: number) {
    if (b.expires && Date.parse(b.expires) <= now) {
      this.overdue++;
      this.overdueBytes += b.bytes;
    }
    if (!b.active) return;
    this.max = Math.max(this.max, b.bytes);
    const bin = Math.ceil(Math.log(Math.max(1, b.bytes)) / Math.log(1.01));
    this.bins.set(bin, (this.bins.get(bin) ?? 0) + 1);
  }
  report() {
    const { total, users, local, accepted, overdue, overdueBytes, max, tiers } =
      this;
    const percentiles = [50, 90, 95, 99].map((p) => {
      let left = Math.ceil((total.active * p) / 100);
      for (const k of [...this.bins.keys()].sort((a, b) => a - b)) {
        left -= this.bins.get(k)!;
        if (left <= 0) return Math.min(max, Math.round(1.01 ** k));
      }
      return null;
    });
    return {
      total,
      users,
      local,
      accepted,
      overdue,
      overdueBytes,
      max,
      tiers,
      percentiles,
    };
  }
}
