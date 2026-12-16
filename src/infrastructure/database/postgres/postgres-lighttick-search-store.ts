import type {LightTickOwner} from '../../../modules/lighttick/lighttick.types.ts';
import { NATIVE_LEARNING_READING_PHASE } from '../../../modules/lighttick/learning/native-learning-access.ts';
import { recordAnswerMatches } from '../../../modules/lighttick/lighttick-record.service.ts';
import { recordTextMatches } from './postgres-lighttick-record-match.ts';
type Query=(sql:string,values?:unknown[])=>Promise<{rows:Record<string,unknown>[]}>;

export interface LightTickSearchHit {
  kind: 'record' | 'goal' | 'task' | 'article' | 'course';
  id: string;
  title: string;
  snippet?: string;
  goal_id?: string;
  status?: string;
  updated_at: string;
}

const TIMELINE_KINDS = ['record', 'goal', 'task', 'proposal'] as const;
export type TimelineKind = typeof TIMELINE_KINDS[number];
export type TimelineEvent = 'generated' | 'confirmed' | 'modified' | 'undone' | 'applied';
type TimelineActor = 'user' | 'ai' | 'system';
export type TimelineFilter = 'all' | 'ai' | 'mine';

export interface LightTickTimelineItem {
  occurred_at: string;
  kind: TimelineKind;
  id: string;
  title: string;
  goal_id?: string;
  status?: string;
  snippet?: string;
  resource_id?: string;
  event?: TimelineEvent;
  actor?: TimelineActor;
  proposal?: LightTickTimelineProposalCard;
}

// L2.2 对象聚合：提案生命周期折叠为一张卡；steps 为全量原始转变（含留痕编号），不受筛选影响。
export interface LightTickTimelineProposalStep {
  event_id: string;
  occurred_at: string;
  event: TimelineEvent;
  actor: TimelineActor;
  title: string;
}

export interface LightTickTimelineProposalCard {
  proposal_id: string;
  state: TimelineEvent;
  plan_id: string;
  applied_plan_id?: string;
  goal_id?: string;
  steps: LightTickTimelineProposalStep[];
}

export type TimelineAggregate = 'none' | 'proposals';

export interface LightTickTimelineRow extends LightTickTimelineItem {
  cursor_occurred_at: string;
}

/** F4 筛选范围：kind/q/from/to 归一化后既构建 SQL 谓词，又随游标绑定（翻页期间不得漂移）。 */
export interface TimelineScope {
  kind?: TimelineKind;
  q?: string;
  from?: string;
  to?: string;
  /** L3：按转变事件过滤（proposal 生命周期四步与目标确认类事件共用该词表；无 event 的行不命中）。 */
  event?: TimelineEvent;
}

export interface TimelineCursor {
  occurred_at: string;
  kind: TimelineKind;
  id: string;
  filter?: TimelineFilter;
  scope?: TimelineScope;
}

/** L3：周复盘周区间 [from, to) 内的提案足迹计数（按提案去重）。 */
export interface WeeklyProposalSummary {
  ai_generated: number;
  accepted: number;
  undone: number;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface TimelineBound {
  /** 传给 PG 的时刻（ISO，毫秒精度） */
  iso: string;
  /** true＝开区间上界（<），false＝闭区间上界（<=） */
  exclusiveUpper: boolean;
}

/** from 归一化：YYYY-MM-DD＝该 UTC 日 0 点起（含）；RFC3339＝该时刻起（含）。非法返回 null。 */
export function timelineLowerBound(value: string): TimelineBound | null {
  const ms = DAY_RE.test(value) ? Date.parse(`${value}T00:00:00Z`) : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), exclusiveUpper: false };
}

/** to 归一化：YYYY-MM-DD＝含整天（上界取次日 0 点开区间）；RFC3339＝该时刻（含）。非法返回 null。 */
export function timelineUpperBound(value: string): TimelineBound | null {
  const ms = DAY_RE.test(value) ? Date.parse(`${value}T00:00:00Z`) + 86_400_000 : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), exclusiveUpper: DAY_RE.test(value) };
}

const KIND_ORDER: Record<TimelineKind, number> = { record: 0, goal: 1, task: 2, proposal: 3 };

const readableTask = `(
  lesson_source IS NULL OR lesson_source = 'null'::jsonb
  OR EXISTS (
    SELECT 1 FROM zook_lighttick_learning_authorities
    WHERE app_id=$1 AND user_id=$2 AND module='learning'
      AND phase='${NATIVE_LEARNING_READING_PHASE}' AND reading_enabled
  )
)`;

export class PostgresSearchStore {
  constructor(private readonly query: Query) {}

  async searchRecords(owner: LightTickOwner, q: string, limit: number): Promise<LightTickSearchHit[]> {
    const key = q.toLowerCase();
    const result = await this.query(
      `SELECT id, payload, updated_at FROM zook_lighttick_records
       WHERE app_id=$1 AND user_id=$2
         AND (payload->>'archived_at') IS NULL
         AND ${recordTextMatches('$3')}
       ORDER BY updated_at DESC LIMIT $4`,
      [owner.appId, owner.userId, key, limit],
    );
    return result.rows.map(r => {
      const payload = r.payload as { raw_text?: string; guided_answers?: unknown };
      const rawText = payload?.raw_text ?? '';
      const matched = rawText.toLowerCase().includes(key) ? rawText : recordAnswerMatches(payload?.guided_answers, key) ?? rawText;
      const offset = matched.toLowerCase().indexOf(key);
      const start = Math.max(0, offset - Math.min(48, Math.max(0, 200 - q.length)));
      return {
        kind: 'record' as const,
        id: String(r.id),
        title: rawText.split('\n')[0].slice(0, 200) || 'Record',
        snippet: (start ? '…' : '') + matched.slice(start, start + 200) + (matched.length > start + 200 ? '…' : ''),
        updated_at: toIso(r.updated_at),
      };
    });
  }

  async searchGoals(owner: LightTickOwner, q: string, limit: number): Promise<LightTickSearchHit[]> {
    const key = q.toLowerCase();
    const result = await this.query(
      `SELECT id, title, description, status, updated_at FROM zook_lighttick_goals
       WHERE app_id=$1 AND user_id=$2
         AND status NOT IN ('archived')
         AND (position($3 in lower(title))>0 OR position($3 in lower(COALESCE(description,'')))>0)
       ORDER BY updated_at DESC LIMIT $4`,
      [owner.appId, owner.userId, key, limit],
    );
    return result.rows.map(r => ({
      kind: 'goal' as const,
      id: String(r.id),
      title: String(r.title),
      snippet: r.description ? String(r.description).slice(0, 200) : undefined,
      status: String(r.status),
      updated_at: toIso(r.updated_at),
    }));
  }

  async searchTasks(owner: LightTickOwner, q: string, limit: number): Promise<LightTickSearchHit[]> {
    const key = q.toLowerCase();
    const result = await this.query(
      `SELECT id, goal_id, title, notes, status, updated_at FROM zook_lighttick_tasks
       WHERE app_id=$1 AND user_id=$2
         AND ${readableTask}
         AND (position($3 in lower(title))>0 OR position($3 in lower(COALESCE(notes,'')))>0)
       ORDER BY updated_at DESC LIMIT $4`,
      [owner.appId, owner.userId, key, limit],
    );
    return result.rows.map(r => ({
      kind: 'task' as const,
      id: String(r.id),
      title: String(r.title),
      snippet: r.notes ? String(r.notes).slice(0, 200) : undefined,
      goal_id: r.goal_id ? String(r.goal_id) : undefined,
      status: String(r.status),
      updated_at: toIso(r.updated_at),
    }));
  }

  async searchArticles(owner: LightTickOwner, q: string, limit: number): Promise<LightTickSearchHit[]> {
    const key = q.toLowerCase();
    const result = await this.query(
      `SELECT id, title, summary, topic, updated_at FROM zook_lighttick_reading_articles
       WHERE app_id=$1 AND user_id=$2
         AND (position($3 in lower(title))>0
           OR position($3 in lower(COALESCE(summary,'')))>0
           OR position($3 in lower(COALESCE(body,'')))>0
           OR position($3 in lower(COALESCE(topic,'')))>0)
       ORDER BY updated_at DESC LIMIT $4`,
      [owner.appId, owner.userId, key, limit],
    );
    return result.rows.map(r => ({
      kind: 'article' as const,
      id: String(r.id),
      title: String(r.title).slice(0, 200),
      snippet: r.summary
        ? String(r.summary).slice(0, 200)
        : r.topic
          ? String(r.topic).slice(0, 200)
          : undefined,
      updated_at: toIso(r.updated_at),
    }));
  }

  async searchCourses(owner: LightTickOwner, q: string, limit: number): Promise<LightTickSearchHit[]> {
    const key = q.toLowerCase();
    const result = await this.query(
      `SELECT id, payload->'brief'->>'title' AS title,
              payload->'brief'->>'goal' AS goal,
              payload->>'status' AS status,
              COALESCE(payload->>'updatedAt', '') AS updated_at
       FROM zook_lighttick_learning_routes
       WHERE app_id=$1 AND user_id=$2
         AND COALESCE(payload->>'status','') <> 'archived'
         AND (position($3 in lower(COALESCE(payload->'brief'->>'title','')))>0
           OR position($3 in lower(COALESCE(payload->'brief'->>'goal','')))>0
           OR position($3 in lower(COALESCE((payload->'document')::text,'')))>0)
       ORDER BY COALESCE(payload->>'updatedAt','') DESC LIMIT $4`,
      [owner.appId, owner.userId, key, limit],
    );
    return result.rows.map(r => ({
      kind: 'course' as const,
      id: String(r.id),
      title: (String(r.title ?? '') || '课程').slice(0, 200),
      snippet: r.goal ? String(r.goal).slice(0, 200) : undefined,
      status: r.status ? String(r.status) : undefined,
      updated_at: toIso(r.updated_at),
    }));
  }

  async listTimeline(owner: LightTickOwner, limit: number, cursor?: TimelineCursor, filter: TimelineFilter = 'all',
    aggregate: TimelineAggregate = 'none', scope: TimelineScope = {}): Promise<LightTickTimelineRow[]> {
    // 占位符按 SQL 文本出现顺序编号：proposalCte 锚定谓词 → combined WHERE → LIMIT。
    const values: unknown[] = [owner.appId, owner.userId];
    const addParam = (value: unknown): string => { values.push(value); return `$${values.length}`; };
    const conditions: string[] = [];
    const scopeFrom = scope.from ? timelineLowerBound(scope.from) : undefined;
    const scopeTo = scope.to ? timelineUpperBound(scope.to) : undefined;
    if (scope.from && !scopeFrom) throw new Error('timeline scope from is not a valid date or instant');
    if (scope.to && !scopeTo) throw new Error('timeline scope to is not a valid date or instant');
    // 聚合卡锚定与逐行共用同一套 q/日期谓词（kind 只在 combined 层过滤），
    // 保证 aggregate=proposals 与逐行模式的筛选语义一致。
    const anchorScope: string[] = [];
    if (aggregate === 'proposals') {
      // event 必须参与锚定筛选：否则聚合卡锚在最新转变（如 undone），再按 event=generated 过滤会整卡丢失。
      if (scope.event) anchorScope.push(`event = ${addParam(scope.event)}::text`);
      if (scope.q) {
        const pq = addParam(scope.q);
        anchorScope.push(`(strpos(lower(COALESCE(title, '')), lower(${pq})) > 0 OR strpos(lower(COALESCE(reason, '')), lower(${pq})) > 0)`);
      }
      if (scopeFrom) anchorScope.push(`occurred_at >= ${addParam(scopeFrom.iso)}::timestamptz`);
      if (scopeTo) anchorScope.push(`occurred_at ${scopeTo.exclusiveUpper ? '<' : '<='} ${addParam(scopeTo.iso)}::timestamptz`);
    }
    if (cursor) {
      const pAt = addParam(cursor.occurred_at);
      const pRank = addParam(KIND_ORDER[cursor.kind]);
      const pId = addParam(cursor.id);
      conditions.push(`(occurred_at < ${pAt}::timestamptz OR (
            occurred_at = ${pAt}::timestamptz AND (
              kind_rank > ${pRank}::int OR (kind_rank = ${pRank}::int AND id COLLATE "C" < ${pId}::text COLLATE "C")
            )
          ))`);
    }
    if (filter === 'ai') conditions.push("actor='ai'");
    if (filter === 'mine') conditions.push("actor='user' AND event IN ('confirmed', 'modified', 'undone')");
    if (scope.kind) conditions.push(`kind_rank = ${addParam(KIND_ORDER[scope.kind])}::int`);
    if (scope.event) conditions.push(`event = ${addParam(scope.event)}::text`);
    if (scope.q) {
      const pq = addParam(scope.q);
      conditions.push(`(strpos(lower(COALESCE(title, '')), lower(${pq})) > 0 OR strpos(lower(COALESCE(snippet, '')), lower(${pq})) > 0)`);
    }
    if (scopeFrom) conditions.push(`occurred_at >= ${addParam(scopeFrom.iso)}::timestamptz`);
    if (scopeTo) conditions.push(`occurred_at ${scopeTo.exclusiveUpper ? '<' : '<='} ${addParam(scopeTo.iso)}::timestamptz`);
    // L2.2 聚合：每个提案只出一张卡，锚定在与筛选匹配的最新转变上（与逐行模式的筛选语义一致），
    // steps 保留全量转变；卡片按提案为单位分页，同一提案跨页不重复、不丢失。
    const anchorParts: string[] = [];
    if (filter === 'ai') anchorParts.push("actor='ai'");
    if (filter === 'mine') anchorParts.push("actor='user' AND event IN ('confirmed','modified','undone')");
    anchorParts.push(...anchorScope);
    const anchorMatch = anchorParts.length ? 'WHERE ' + anchorParts.join(' AND ') : '';
    const proposalCte = aggregate === 'proposals' ? `
      proposal_transitions AS (
        SELECT p.id AS proposal_id, p.reason, p.plan_id,
               applied.id AS applied_plan_id, source_plan.goal_id,
               transition.occurred_at, transition.rank, transition.event, transition.actor, transition.title
        FROM zook_lighttick_change_proposals p
        JOIN zook_lighttick_plan_cycles source_plan ON
          source_plan.id=p.plan_id AND source_plan.app_id=p.app_id AND source_plan.user_id=p.user_id
        LEFT JOIN zook_lighttick_plan_cycles applied ON
          applied.id=p.impact->>'applied_plan_id' AND applied.app_id=p.app_id AND applied.user_id=p.user_id
          AND applied.source='proposal:' || p.id
        LEFT JOIN LATERAL (
          SELECT u.occurred_at FROM zook_lighttick_execution_events u
          WHERE u.aggregate_id IN (applied.id, p.id) AND u.app_id=p.app_id AND u.user_id=p.user_id
            AND ((u.aggregate_type='plan' AND u.aggregate_id=applied.id AND u.event_type='plan_proposal_undone')
              OR (u.aggregate_type='proposal' AND u.aggregate_id=p.id AND u.event_type='proposal_undone'))
          ORDER BY u.occurred_at ASC LIMIT 1
        ) undone ON true
        CROSS JOIN LATERAL (VALUES
          (p.created_at, '1', 'generated', CASE WHEN p.impact ? 'ai_run_id' THEN 'ai' ELSE 'system' END, '生成调整提案'),
          (CASE WHEN p.status IN ('accepted','undone') THEN p.decided_at END, '2', 'confirmed', 'user', '确认调整提案'),
          (CASE WHEN applied.id IS NOT NULL THEN p.decided_at END, '3', 'applied', 'system', '应用计划调整'),
          (undone.occurred_at, '4', 'undone', 'user', '撤销计划调整')
        ) AS transition(occurred_at, rank, event, actor, title)
        WHERE p.app_id=$1 AND p.user_id=$2 AND source_plan.source <> 'learning_schedule'
          AND transition.occurred_at IS NOT NULL
      ), proposal_anchor AS (
        SELECT DISTINCT ON (proposal_id) proposal_id, occurred_at, rank, event, actor, title
        FROM proposal_transitions
        ${anchorMatch}
        ORDER BY proposal_id, occurred_at DESC, rank DESC
      ), proposal_card AS (
        SELECT t.proposal_id, t.reason, t.plan_id, t.applied_plan_id, t.goal_id,
               jsonb_agg(jsonb_build_object(
                 'event_id', t.proposal_id || ':' || t.rank,
                 'occurred_at', to_char(t.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                 'event', t.event, 'actor', t.actor, 'title', t.title
               ) ORDER BY t.rank) AS steps,
               a.occurred_at AS anchor_at, a.rank AS anchor_rank,
               a.event AS anchor_event, a.actor AS anchor_actor, a.title AS anchor_title
        FROM proposal_transitions t
        JOIN proposal_anchor a ON a.proposal_id = t.proposal_id
        GROUP BY t.proposal_id, t.reason, t.plan_id, t.applied_plan_id, t.goal_id,
                 a.occurred_at, a.rank, a.event, a.actor, a.title
      ), ` : '';
    const proposalRows = aggregate === 'proposals'
      ? `SELECT card.anchor_at, 3, card.proposal_id || ':' || card.anchor_rank,
               card.anchor_title, card.goal_id, NULL::text, card.reason, card.proposal_id,
               card.anchor_event, card.anchor_actor,
               card.steps, card.plan_id, card.applied_plan_id
         FROM proposal_card card`
      : `SELECT transition.occurred_at, 3, p.id || ':' || transition.rank,
               transition.title, source_plan.goal_id, NULL::text, p.reason, p.id, transition.event, transition.actor,
               NULL::jsonb AS steps, NULL::text AS plan_id, NULL::text AS applied_plan_id
         FROM zook_lighttick_change_proposals p
         JOIN zook_lighttick_plan_cycles source_plan ON
           source_plan.id=p.plan_id AND source_plan.app_id=p.app_id AND source_plan.user_id=p.user_id
         LEFT JOIN zook_lighttick_plan_cycles applied ON
           applied.id=p.impact->>'applied_plan_id' AND applied.app_id=p.app_id AND applied.user_id=p.user_id
           AND applied.source='proposal:' || p.id
         LEFT JOIN LATERAL (
           SELECT u.occurred_at FROM zook_lighttick_execution_events u
           WHERE u.aggregate_id IN (applied.id, p.id) AND u.app_id=p.app_id AND u.user_id=p.user_id
             AND ((u.aggregate_type='plan' AND u.aggregate_id=applied.id AND u.event_type='plan_proposal_undone')
               OR (u.aggregate_type='proposal' AND u.aggregate_id=p.id AND u.event_type='proposal_undone'))
           ORDER BY u.occurred_at ASC LIMIT 1
         ) undone ON true
         CROSS JOIN LATERAL (VALUES
           (p.created_at, '1', 'generated', CASE WHEN p.impact ? 'ai_run_id' THEN 'ai' ELSE 'system' END, '生成调整提案'),
           (CASE WHEN p.status IN ('accepted','undone') THEN p.decided_at END, '2', 'confirmed', 'user', '确认调整提案'),
           (CASE WHEN applied.id IS NOT NULL THEN p.decided_at END, '3', 'applied', 'system', '应用计划调整'),
           (undone.occurred_at, '4', 'undone', 'user', '撤销计划调整')
         ) AS transition(occurred_at, rank, event, actor, title)
         WHERE p.app_id=$1 AND p.user_id=$2 AND source_plan.source <> 'learning_schedule'
           AND transition.occurred_at IS NOT NULL`;
    // pg converts timestamps to millisecond Dates. Keyset comparisons need the full database precision.
    const sql = `
      WITH ${proposalCte}combined AS (
        SELECT
          updated_at AS occurred_at,
          0 AS kind_rank,
          id,
          SPLIT_PART(payload->>'raw_text', E'\n', 1) AS title,
          NULL::text AS goal_id,
          NULL::text AS status,
          CASE WHEN length(payload->>'raw_text') > 200
               THEN substr(payload->>'raw_text', 1, 200) || '…'
               ELSE payload->>'raw_text' END AS snippet,
          NULL::text AS resource_id, NULL::text AS event, NULL::text AS actor,
          NULL::jsonb AS steps, NULL::text AS plan_id, NULL::text AS applied_plan_id
        FROM zook_lighttick_records
        WHERE app_id=$1 AND user_id=$2 AND (payload->>'archived_at') IS NULL
        UNION ALL
        SELECT
          updated_at AS occurred_at,
          1 AS kind_rank,
          id,
          title,
          NULL::text AS goal_id,
          status,
          CASE WHEN length(COALESCE(description,'')) > 200
               THEN substr(description, 1, 200) || '…'
               ELSE description END AS snippet,
          NULL::text, NULL::text, NULL::text,
          NULL::jsonb, NULL::text, NULL::text
        FROM zook_lighttick_goals
        WHERE app_id=$1 AND user_id=$2 AND status NOT IN ('archived')
        UNION ALL
        SELECT
          updated_at AS occurred_at,
          2 AS kind_rank,
          id,
          title,
          goal_id,
          status,
          CASE WHEN length(COALESCE(notes,'')) > 200
               THEN substr(notes, 1, 200) || '…'
               ELSE notes END AS snippet,
          NULL::text, NULL::text, NULL::text,
          NULL::jsonb, NULL::text, NULL::text
        FROM zook_lighttick_tasks
        WHERE app_id=$1 AND user_id=$2 AND ${readableTask}
        UNION ALL
        -- 提案转变行以 reason 作 snippet：足迹「人话摘要」的内容来源（contract 内已有可选 snippet 字段，不改形状）
        ${proposalRows}
        UNION ALL
        SELECT e.occurred_at, 1, e.id,
          CASE e.event_type
            WHEN 'review_agreement_confirmed' THEN '确认跨期约定'
            WHEN 'review_agreement_withdrawn' THEN '撤回跨期约定'
            WHEN 'goal_condition_confirmed' THEN '确认每日时间上限'
            ELSE '撤回每日时间上限'
          END,
          g.id, NULL::text,
          -- L2.2b 跨期约定/每日上限按关联版本补内容：只读目标约束历史里的本人确认正文
          -- （statement / 上限值），不联查来源（周复盘/反思/建议）正文——来源撤权不泄露历史正文，
          -- 已确认历史仍可回看；查不到对应版本则退回无 snippet 的旧行为。
          CASE WHEN e.event_type IN ('review_agreement_confirmed', 'review_agreement_withdrawn') THEN (
              SELECT elem->>'statement'
              FROM jsonb_array_elements(COALESCE(g.constraints->'review_agreements', '[]'::jsonb)) elem
              WHERE elem->>'id' = e.payload->>'agreement_id'
                AND (elem->>'version') = e.payload->>'agreement_version'
              LIMIT 1)
            ELSE (
              SELECT CASE WHEN elem->>'daily_minutes' IS NULL THEN '不设每日上限'
                          ELSE '每天 ' || (elem->>'daily_minutes') || ' 分钟' END
                || CASE WHEN elem->>'scope' = 'temporary'
                        THEN '（' || (elem->>'starts_on') || ' 至 ' || COALESCE(elem->>'ends_on', '') || '）'
                        ELSE '' END
                || CASE WHEN COALESCE(elem->>'reason', '') <> '' THEN '；' || (elem->>'reason') ELSE '' END
              FROM jsonb_array_elements(COALESCE(g.constraints->'confirmed_planning_conditions'->'revisions', '[]'::jsonb)) elem
              WHERE elem->>'id' = e.payload->>'condition_id'
                AND (elem->>'revision') = e.payload->>'condition_version'
              LIMIT 1)
          END,
          g.id,
          CASE
            WHEN e.event_type IN ('review_agreement_withdrawn', 'goal_condition_invalidated') THEN 'undone'
            WHEN COALESCE(e.payload->>'agreement_version', e.payload->>'condition_version') = '1' THEN 'confirmed'
            ELSE 'modified'
          END, 'user',
          NULL::jsonb, NULL::text, NULL::text
        FROM zook_lighttick_execution_events e
        JOIN zook_lighttick_goals g ON g.id=e.aggregate_id AND g.app_id=e.app_id AND g.user_id=e.user_id
        WHERE e.app_id=$1 AND e.user_id=$2 AND e.aggregate_type='goal'
          AND e.event_type IN ('review_agreement_confirmed', 'review_agreement_withdrawn', 'goal_condition_confirmed', 'goal_condition_invalidated')
          AND g.status <> 'archived'
      )
      SELECT occurred_at, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_occurred_at,
             kind_rank, id, title, goal_id, status, snippet, resource_id, event, actor, steps, plan_id, applied_plan_id
      FROM combined
      ${conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''}
      ORDER BY occurred_at DESC, kind_rank ASC, id COLLATE "C" DESC
      LIMIT ${addParam(limit)}
    `;
    const result = await this.query(sql, values);
    return result.rows.map(r => {
      const kind = TIMELINE_KINDS[Number(r.kind_rank)];
      const steps = Array.isArray(r.steps) ? (r.steps as Record<string, unknown>[]).map(s => ({
        event_id: String(s.event_id),
        occurred_at: new Date(String(s.occurred_at)).toISOString(),
        event: s.event as TimelineEvent,
        actor: s.actor as TimelineActor,
        title: String(s.title).slice(0, 500),
      })) : undefined;
      return {
        occurred_at: toIso(r.occurred_at),
        cursor_occurred_at: String(r.cursor_occurred_at),
        kind,
        id: String(r.id),
        title: r.title ? String(r.title).slice(0, 500) : '',
        goal_id: r.goal_id ? String(r.goal_id) : undefined,
        status: r.status ? String(r.status) : undefined,
        snippet: r.snippet ? String(r.snippet).slice(0, 400) : undefined,
        ...(r.event ? { event: r.event as TimelineEvent, actor: r.actor as TimelineActor, resource_id: String(r.resource_id) } : {}),
        ...(steps && r.plan_id ? {
          proposal: {
            proposal_id: String(r.resource_id),
            state: steps.at(-1)!.event,
            plan_id: String(r.plan_id),
            ...(r.applied_plan_id ? { applied_plan_id: String(r.applied_plan_id) } : {}),
            ...(r.goal_id ? { goal_id: String(r.goal_id) } : {}),
            steps,
          },
        } : {}),
      };
    });
  }

  /**
   * L3 周复盘足迹计数：与足迹提案转变同源（同一 CTE 四条转变、排除 learning_schedule 来源计划），
   * 时间窗 [fromIso, toIso) 内按提案去重：AI 新提案（generated 且 actor=ai）/ 接受（confirmed）/ 撤销（undone）。
   * 上周生成本周接受并撤销 → 本周 0/1/1；applied 是接受的派生不重复计；拒绝不产生 confirmed 不计。
   */
  async weeklyProposalSummary(owner: LightTickOwner, fromIso: string, toIso: string): Promise<WeeklyProposalSummary> {
    const result = await this.query(
      `WITH proposal_transitions AS (
        SELECT p.id AS proposal_id, transition.occurred_at, transition.event, transition.actor
        FROM zook_lighttick_change_proposals p
        JOIN zook_lighttick_plan_cycles source_plan ON
          source_plan.id=p.plan_id AND source_plan.app_id=p.app_id AND source_plan.user_id=p.user_id
        LEFT JOIN zook_lighttick_plan_cycles applied ON
          applied.id=p.impact->>'applied_plan_id' AND applied.app_id=p.app_id AND applied.user_id=p.user_id
          AND applied.source='proposal:' || p.id
        LEFT JOIN LATERAL (
          SELECT u.occurred_at FROM zook_lighttick_execution_events u
          WHERE u.aggregate_id IN (applied.id, p.id) AND u.app_id=p.app_id AND u.user_id=p.user_id
            AND ((u.aggregate_type='plan' AND u.aggregate_id=applied.id AND u.event_type='plan_proposal_undone')
              OR (u.aggregate_type='proposal' AND u.aggregate_id=p.id AND u.event_type='proposal_undone'))
          ORDER BY u.occurred_at ASC LIMIT 1
        ) undone ON true
        CROSS JOIN LATERAL (VALUES
          (p.created_at, '1', 'generated', CASE WHEN p.impact ? 'ai_run_id' THEN 'ai' ELSE 'system' END),
          (CASE WHEN p.status IN ('accepted','undone') THEN p.decided_at END, '2', 'confirmed', 'user'),
          (CASE WHEN applied.id IS NOT NULL THEN p.decided_at END, '3', 'applied', 'system'),
          (undone.occurred_at, '4', 'undone', 'user')
        ) AS transition(occurred_at, rank, event, actor)
        WHERE p.app_id=$1 AND p.user_id=$2 AND source_plan.source <> 'learning_schedule'
          AND transition.occurred_at IS NOT NULL
      )
      SELECT
        COUNT(DISTINCT proposal_id) FILTER (WHERE event='generated' AND actor='ai') AS ai_generated,
        COUNT(DISTINCT proposal_id) FILTER (WHERE event='confirmed') AS accepted,
        COUNT(DISTINCT proposal_id) FILTER (WHERE event='undone') AS undone
      FROM proposal_transitions
      WHERE occurred_at >= $3::timestamptz AND occurred_at < $4::timestamptz`,
      [owner.appId, owner.userId, fromIso, toIso],
    );
    const row = result.rows[0] ?? {};
    return { ai_generated: Number(row.ai_generated ?? 0), accepted: Number(row.accepted ?? 0), undone: Number(row.undone ?? 0) };
  }
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return String(value);
}

export { KIND_ORDER };
