import type { LightTickOwner } from "./lighttick.types.ts";
import type { LightTickRepository } from "./lighttick.repository.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { LightTickSearchHit, LightTickTimelineItem, TimelineCursor, TimelineEvent, TimelineFilter, TimelineScope } from "../../infrastructure/database/postgres/postgres-lighttick-search-store.ts";
import { timelineLowerBound, timelineUpperBound } from "../../infrastructure/database/postgres/postgres-lighttick-search-store.ts";

export type LightTickSearchScope = 'record' | 'goal' | 'task' | 'article' | 'course';

export interface LightTickSearchQuery {
  q: string;
  scope?: LightTickSearchScope[];
  limit?: number;
}

export interface LightTickSearchResult {
  items: LightTickSearchHit[];
  has_more: boolean;
}

export interface LightTickTimelineQuery {
  limit?: number;
  cursor?: string;
  filter?: string;
  aggregate?: string;
  kind?: string;
  q?: string;
  from?: string;
  to?: string;
  event?: string;
}

export interface LightTickTimelinePage {
  items: LightTickTimelineItem[];
  next_cursor?: string;
}

const VALID_SCOPES: ReadonlySet<LightTickSearchScope> = new Set(['record', 'goal', 'task', 'article', 'course']);
const timelineKinds = ['record', 'goal', 'task', 'proposal'] as const;
const timelineEvents = ['generated', 'confirmed', 'modified', 'undone', 'applied'] as const;
const filters: readonly TimelineFilter[] = ['all', 'ai', 'mine'];
const isFilter = (value: unknown): value is TimelineFilter => filters.some(filter => filter === value);
const isTimelineKind = (value: unknown): value is TimelineScope['kind'] => timelineKinds.some(kind => kind === value);
const isTimelineEvent = (value: unknown): value is TimelineEvent => timelineEvents.some(event => event === value);

/** F4/L3 筛选范围归一化：空值省略、q 去首尾空白，from/to 校验时刻或日期形态，event 限定转变类型。 */
function normalizeTimelineScope(query: { kind?: string; q?: string; from?: string; to?: string; event?: string }): TimelineScope {
  const scope: TimelineScope = {};
  const kind = typeof query.kind === 'string' && query.kind !== '' ? query.kind : undefined;
  if (kind !== undefined) {
    if (!isTimelineKind(kind))
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'kind must be record, goal, task, or proposal.');
    scope.kind = kind;
  }
  const event = typeof query.event === 'string' && query.event !== '' ? query.event : undefined;
  if (event !== undefined) {
    if (!isTimelineEvent(event))
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'event must be generated, confirmed, modified, undone, or applied.');
    scope.event = event;
  }
  const q = typeof query.q === 'string' ? query.q.trim() : '';
  if (q !== '') {
    if (q.length > 100) throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'q must be at most 100 characters.');
    scope.q = q;
  }
  const from = typeof query.from === 'string' && query.from !== '' ? query.from : undefined;
  const to = typeof query.to === 'string' && query.to !== '' ? query.to : undefined;
  const lower = from !== undefined ? timelineLowerBound(from) : undefined;
  const upper = to !== undefined ? timelineUpperBound(to) : undefined;
  if (from !== undefined) {
    if (!lower) throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'from must be an RFC3339 instant or a YYYY-MM-DD date.');
    scope.from = from;
  }
  if (to !== undefined) {
    if (!upper) throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'to must be an RFC3339 instant or a YYYY-MM-DD date.');
    scope.to = to;
  }
  if (lower && upper) {
    const upperInclusiveMs = Date.parse(upper.iso) - (upper.exclusiveUpper ? 1 : 0);
    if (Date.parse(lower.iso) > upperInclusiveMs)
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'from must not be after to.');
  }
  return scope;
}

function scopeEquals(a: TimelineScope | undefined, b: TimelineScope): boolean {
  return (a?.kind ?? undefined) === b.kind && (a?.q ?? undefined) === b.q
    && (a?.from ?? undefined) === b.from && (a?.to ?? undefined) === b.to
    && (a?.event ?? undefined) === b.event;
}

function normalizeScopeField(scope: Partial<TimelineScope>): TimelineScope {
  return normalizeTimelineScope({ kind: scope.kind, q: scope.q, from: scope.from, to: scope.to, event: scope.event });
}

export class LightTickSearchService {
  constructor(private readonly repository: LightTickRepository) {}

  async search(owner: LightTickOwner, query: LightTickSearchQuery): Promise<LightTickSearchResult> {
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    if (!q || q.length > 200)
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'q must be 1-200 characters.');

    let scope: LightTickSearchScope[] = ['record', 'goal', 'task', 'article', 'course'];
    if (query.scope !== undefined) {
      if (!Array.isArray(query.scope))
        throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'scope must be an array.');
      scope = [];
      for (const entry of query.scope) {
        const raw = String(entry).trim();
        if (!VALID_SCOPES.has(raw as LightTickSearchScope))
          throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'scope contains invalid kind.');
        if (!scope.includes(raw as LightTickSearchScope)) scope.push(raw as LightTickSearchScope);
      }
      if (scope.length === 0)
        throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'scope must not be empty.');
    }

    const limit = query.limit === undefined ? 20 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'limit must be 1-50.');

    const perKindLimit = limit + 1; // fetch one extra per kind to detect has_more accurately after merge
    const hits: LightTickSearchHit[] = [];
    const calls: Promise<LightTickSearchHit[]>[] = [];
    if (scope.includes('record')) calls.push(this.repository.searchRecords(owner, q, perKindLimit));
    if (scope.includes('goal')) calls.push(this.repository.searchGoals(owner, q, perKindLimit));
    if (scope.includes('task')) calls.push(this.repository.searchTasks(owner, q, perKindLimit));
    if (scope.includes('article')) calls.push(this.repository.searchArticles(owner, q, perKindLimit));
    if (scope.includes('course')) calls.push(this.repository.searchCourses(owner, q, perKindLimit));

    const settled = await Promise.all(calls);
    for (const batch of settled) hits.push(...batch);
    hits.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));

    const slice = hits.slice(0, limit);
    return { items: slice, has_more: hits.length > limit };
  }

  async timeline(owner: LightTickOwner, query: LightTickTimelineQuery): Promise<LightTickTimelinePage> {
    const limit = query.limit === undefined ? 30 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'limit must be 1-100.');

    const filter = query.filter ?? 'all';
    if (!isFilter(filter)) throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'filter must be all, ai, or mine.');
    const aggregate = query.aggregate ?? 'none';
    if (aggregate !== 'none' && aggregate !== 'proposals')
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'aggregate must be none or proposals.');
    const scope = normalizeTimelineScope(query);
    let cursor: TimelineCursor | undefined;
    if (query.cursor !== undefined && query.cursor !== '') {
      cursor = decodeCursor(query.cursor);
      // 游标绑定完整筛选范围（filter＋kind/q/from/to）：翻页期间换了条件就拒绝，避免串页漏项。
      if ((cursor.filter ?? 'all') !== filter || !scopeEquals(cursor.scope, scope))
        throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'Use a cursor from the same footprint filter.');
    }

    const rows = await this.repository.listTimeline(owner, limit + 1, cursor, filter, aggregate, scope);
    const page = rows.slice(0, limit);
    const items = page.map(({ cursor_occurred_at: _cursor, ...item }) => item);
    const hasMore = rows.length > limit;
    const last = page.at(-1);
    const hasScope = scope.kind !== undefined || scope.q !== undefined || scope.from !== undefined || scope.to !== undefined || scope.event !== undefined;
    const next_cursor = hasMore && last
      ? encodeCursor({ occurred_at: last.cursor_occurred_at, kind: last.kind, id: last.id,
        ...(filter === 'all' ? {} : { filter }), ...(hasScope ? { scope } : {}) })
      : undefined;
    return { items, next_cursor };
  }
}

export function encodeCursor(cursor: TimelineCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeCursor(value: string): TimelineCursor {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString()) as Partial<TimelineCursor>;
    if (
      typeof parsed !== 'object' || parsed === null ||
      typeof parsed.occurred_at !== 'string' || !Number.isFinite(Date.parse(parsed.occurred_at)) ||
      typeof parsed.id !== 'string' || !parsed.id ||
      !timelineKinds.includes(parsed.kind as typeof timelineKinds[number]) ||
      (parsed.filter !== undefined && !isFilter(parsed.filter)) ||
      (parsed.scope !== undefined && (
        typeof parsed.scope !== 'object' || parsed.scope === null ||
        (parsed.scope.kind !== undefined && !isTimelineKind(parsed.scope.kind)) ||
        (parsed.scope.q !== undefined && (typeof parsed.scope.q !== 'string' || parsed.scope.q.trim() === '' || parsed.scope.q.length > 100)) ||
        (parsed.scope.from !== undefined && (typeof parsed.scope.from !== 'string' || !timelineLowerBound(parsed.scope.from))) ||
        (parsed.scope.to !== undefined && (typeof parsed.scope.to !== 'string' || !timelineUpperBound(parsed.scope.to))) ||
        (parsed.scope.event !== undefined && !isTimelineEvent(parsed.scope.event))
      ))
    ) {
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'cursor is malformed.');
    }
    return { occurred_at: parsed.occurred_at, kind: parsed.kind as TimelineCursor['kind'], id: parsed.id,
      ...(parsed.filter ? { filter: parsed.filter } : {}),
      ...(parsed.scope ? { scope: normalizeScopeField(parsed.scope as Partial<TimelineScope>) } : {}) };
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'cursor is malformed.');
  }
}
