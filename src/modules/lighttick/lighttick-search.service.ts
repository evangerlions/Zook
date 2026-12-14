import type { LightTickOwner } from "./lighttick.types.ts";
import type { LightTickRepository } from "./lighttick.repository.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type { LightTickSearchHit, LightTickTimelineItem, TimelineCursor, TimelineFilter } from "../../infrastructure/database/postgres/postgres-lighttick-search-store.ts";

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
}

export interface LightTickTimelinePage {
  items: LightTickTimelineItem[];
  next_cursor?: string;
}

const VALID_SCOPES: ReadonlySet<LightTickSearchScope> = new Set(['record', 'goal', 'task', 'article', 'course']);
const timelineKinds = ['record', 'goal', 'task', 'proposal'] as const;
const filters: readonly TimelineFilter[] = ['all', 'ai', 'mine'];
const isFilter = (value: unknown): value is TimelineFilter => filters.some(filter => filter === value);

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
    let cursor: TimelineCursor | undefined;
    if (query.cursor !== undefined && query.cursor !== '') {
      cursor = decodeCursor(query.cursor);
      if ((cursor.filter ?? 'all') !== filter)
        throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'Use a cursor from the same footprint filter.');
    }

    const rows = await this.repository.listTimeline(owner, limit + 1, cursor, filter, aggregate);
    const page = rows.slice(0, limit);
    const items = page.map(({ cursor_occurred_at: _cursor, ...item }) => item);
    const hasMore = rows.length > limit;
    const last = page.at(-1);
    const next_cursor = hasMore && last
      ? encodeCursor({ occurred_at: last.cursor_occurred_at, kind: last.kind, id: last.id, ...(filter === 'all' ? {} : { filter }) })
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
      (parsed.filter !== undefined && !isFilter(parsed.filter))
    ) {
      throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'cursor is malformed.');
    }
    return { occurred_at: parsed.occurred_at, kind: parsed.kind as TimelineCursor['kind'], id: parsed.id,
      ...(parsed.filter ? { filter: parsed.filter } : {}) };
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    throw new ApplicationError(400, 'REQ_FIELD_INVALID', 'cursor is malformed.');
  }
}
