import { ApplicationError } from '../../../shared/errors.ts';
import type { LightTickGoalRow } from '../lighttick.types.ts';
import { dateOnly } from '../manual/manual-planning.types.ts';
import { conditionHistory } from './confirmed-conditions.ts';

/** Cross-cycle coach agreements: reviewed facts and the owner's confirmed wording, with provenance. */
export interface AgreementRevision {
  id: string;
  revision: number;
  sequence: number;
  source_kind: 'next_week_advice' | 'reflection' | 'condition';
  source_ref_id: string;
  source_ref_version: number | null;
  statement: string;
  scope: 'ongoing' | 'temporary';
  starts_on: string;
  ends_on: string | null;
  carry_forward: boolean;
  active: boolean;
  corrects_revision: number | null;
  ai_interpretation: string | null;
  reason: string;
  confirmed_at: string;
}

/** Carried agreements for a planning window. AI interpretation is never carried; only the confirmed statement is. */
export interface CarriedAgreement {
  id: string;
  revision: number;
  statement: string;
  scope: 'ongoing' | 'temporary';
  starts_on: string;
  ends_on: string | null;
}

export type AgreementWindowStatus = 'carried' | 'not_carried' | 'expired' | 'upcoming' | 'retracted' | 'source_revoked';

const namespace = 'confirmed_coach_agreements';

function invalid(message: string): never { throw new ApplicationError(422, 'LIGHTTICK_PLAN_CONSTRAINT_FAILED', message); }
function conflict(message: string): never { throw new ApplicationError(409, 'LIGHTTICK_VERSION_CONFLICT', message); }

function valid(v: any): v is AgreementRevision {
  return v && typeof v.id === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(v.id) && Number.isInteger(v.revision) && v.revision > 0 &&
    Number.isInteger(v.sequence) && v.sequence > 0 &&
    ['next_week_advice', 'reflection', 'condition'].includes(v.source_kind) &&
    typeof v.source_ref_id === 'string' && v.source_ref_id.length >= 1 && v.source_ref_id.length <= 128 &&
    (v.source_ref_version === null || Number.isInteger(v.source_ref_version) && v.source_ref_version >= 1) &&
    typeof v.statement === 'string' && v.statement.trim().length > 0 && v.statement.length <= 1000 &&
    ['ongoing', 'temporary'].includes(v.scope) && dateOnly(v.starts_on) &&
    (v.scope === 'ongoing' ? v.ends_on === null : dateOnly(v.ends_on) && v.ends_on >= v.starts_on &&
      Date.parse(v.ends_on) - Date.parse(v.starts_on) <= 365 * 86400000) &&
    typeof v.carry_forward === 'boolean' && typeof v.active === 'boolean' &&
    (v.corrects_revision === null || Number.isInteger(v.corrects_revision) && v.corrects_revision >= 1) &&
    (v.ai_interpretation === null || typeof v.ai_interpretation === 'string' && v.ai_interpretation.length >= 1 && v.ai_interpretation.length <= 1000) &&
    typeof v.reason === 'string' && v.reason.trim().length > 0 && v.reason.length <= 1000 &&
    typeof v.confirmed_at === 'string' && Number.isFinite(Date.parse(v.confirmed_at));
}

export function agreementHistory(goal: LightTickGoalRow): AgreementRevision[] {
  const value = goal.constraints[namespace] as any;
  if (value === undefined) return [];
  if (!value || value.schema_version !== 1 || !Array.isArray(value.revisions) || value.revisions.length > 512 ||
    value.revisions.some((v: any) => !valid(v)))
    conflict('Saved agreements need reconciliation before planning.');
  const versions = new Map<string, number>();
  let sequence = 0;
  for (const v of value.revisions) {
    if (v.sequence <= sequence || v.revision !== (versions.get(v.id) ?? 0) + 1)
      conflict('Saved agreement history is ambiguous.');
    sequence = v.sequence;
    versions.set(v.id, v.revision);
  }
  return structuredClone(value.revisions);
}

function agreementBase(goal: LightTickGoalRow, input: Record<string, unknown>): { previous: AgreementRevision | undefined; history: AgreementRevision[] } {
  if (!Number.isInteger(input.base_version)) invalid('Review agreement fields and versions.');
  if (input.base_version !== goal.version) conflict('The goal changed; preserve input and read the current agreements.');
  if (['completed', 'archived'].includes(goal.status)) conflict('Stopped goal history is read-only.');
  const history = agreementHistory(goal);
  if (history.length >= 512) invalid('Agreement history reached this version limit; existing history is retained.');
  const id = input.id;
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(id)) invalid('Choose a valid agreement identifier.');
  const previous = history.filter(v => v.id === id).sort((a, b) => b.sequence - a.sequence)[0];
  return { previous, history };
}

/** AI interpretation requires its own explicit authorization and never travels with carried statements. */
function interpretation(input: Record<string, unknown>, previous: string | null): string | null {
  const text = input.ai_interpretation;
  if (text === undefined) return previous;
  if (text === null) return null;
  if (typeof text !== 'string' || !text.trim() || text.length > 1000)
    invalid('Review the AI interpretation text.');
  if (input.ai_interpretation_authorized !== true)
    invalid('Storing an AI interpretation requires its separate authorization.');
  return text.trim();
}

export function agreementCreation(goal: LightTickGoalRow, input: Record<string, unknown>, now: string): AgreementRevision {
  const allowed = ['id', 'base_version', 'source_kind', 'source_ref_id', 'source_ref_version', 'statement', 'scope',
    'starts_on', 'ends_on', 'carry_forward', 'ai_interpretation', 'ai_interpretation_authorized', 'reason'];
  if (Object.keys(input).some(k => !allowed.includes(k))) invalid('Review agreement fields and versions.');
  const { previous, history } = agreementBase(goal, input);
  if (previous) conflict('This agreement already exists; correct its current revision instead.');
  const sourceRefVersion = input.source_ref_version;
  const row: AgreementRevision = {
    id: input.id as string, revision: 1, sequence: goal.version + 1,
    source_kind: input.source_kind as AgreementRevision['source_kind'],
    source_ref_id: input.source_ref_id as string,
    source_ref_version: sourceRefVersion === undefined ? null : sourceRefVersion as number,
    statement: typeof input.statement === 'string' ? input.statement.trim() : '',
    scope: input.scope as AgreementRevision['scope'],
    starts_on: input.starts_on as string,
    ends_on: (input.ends_on === undefined ? null : input.ends_on) as string | null,
    carry_forward: input.carry_forward === true,
    active: true, corrects_revision: null,
    ai_interpretation: interpretation(input, null),
    reason: typeof input.reason === 'string' ? input.reason.trim() : '',
    confirmed_at: now,
  };
  if (!valid(row)) invalid('Confirm a valid statement, source, date window, and reason.');
  return row;
}

export function agreementCorrection(goal: LightTickGoalRow, input: Record<string, unknown>, now: string): AgreementRevision {
  const allowed = ['id', 'base_version', 'base_revision', 'statement', 'scope', 'starts_on', 'ends_on',
    'carry_forward', 'ai_interpretation', 'ai_interpretation_authorized', 'reason'];
  if (Object.keys(input).some(k => !allowed.includes(k))) invalid('Review agreement fields and versions.');
  const { previous, history: _history } = agreementBase(goal, input);
  if (!previous) invalid('Select an existing agreement before correcting it.');
  if (!Number.isInteger(input.base_revision) || input.base_revision !== previous.revision)
    conflict('The agreement changed; review the latest revision before correcting it.');
  if (previous.scope !== input.scope) invalid('A temporary agreement cannot silently become ongoing.');
  if (!previous.active) conflict('A retracted agreement cannot be corrected; confirm a new agreement instead.');
  const row: AgreementRevision = {
    id: previous.id, revision: previous.revision + 1, sequence: goal.version + 1,
    source_kind: previous.source_kind, source_ref_id: previous.source_ref_id, source_ref_version: previous.source_ref_version,
    statement: typeof input.statement === 'string' ? input.statement.trim() : '',
    scope: input.scope as AgreementRevision['scope'],
    starts_on: input.starts_on as string,
    ends_on: (input.ends_on === undefined ? null : input.ends_on) as string | null,
    carry_forward: input.carry_forward === true,
    active: true, corrects_revision: previous.revision,
    ai_interpretation: interpretation(input, previous.ai_interpretation),
    reason: typeof input.reason === 'string' ? input.reason.trim() : '',
    confirmed_at: now,
  };
  if (!valid(row)) invalid('Confirm a valid statement, date window, and reason.');
  return row;
}

export function agreementRetraction(goal: LightTickGoalRow, input: Record<string, unknown>, now: string): AgreementRevision {
  const allowed = ['id', 'base_version', 'base_revision', 'reason'];
  if (Object.keys(input).some(k => !allowed.includes(k))) invalid('Review agreement fields and versions.');
  const { previous, history: _history } = agreementBase(goal, input);
  if (!previous) invalid('Select an existing agreement before retracting it.');
  if (!Number.isInteger(input.base_revision) || input.base_revision !== previous.revision)
    conflict('The agreement changed; review the latest revision before retracting it.');
  if (!previous.active) conflict('This agreement is already retracted; history remains readable.');
  const row: AgreementRevision = {
    ...previous, revision: previous.revision + 1, sequence: goal.version + 1,
    carry_forward: false, active: false, corrects_revision: null,
    reason: typeof input.reason === 'string' ? input.reason.trim() : '',
    confirmed_at: now,
  };
  // Retraction must retain the original applicable window and wording: history stays readable.
  if (!valid(row)) invalid('Confirm a valid reason to retract this agreement.');
  return row;
}

export function agreementsValue(goal: LightTickGoalRow, row: AgreementRevision) {
  return { schema_version: 1, revisions: [...agreementHistory(goal), row] };
}

/** Latest revision per agreement id, plus readable full chains. */
export function latestAgreements(history: AgreementRevision[]): Map<string, AgreementRevision> {
  const latest = new Map<string, AgreementRevision>();
  for (const v of history)
    if (!latest.has(v.id) || latest.get(v.id)!.sequence < v.sequence) latest.set(v.id, v);
  return latest;
}

export interface AgreementSourceRow {
  kind: 'next_week_advice' | 'reflection' | 'condition';
  ref_id: string;
  ref_version: number | null;
}

/** Source de-authorization is checked at read time: a removed or edited source stops carrying, with a readable reason. */
export function sourceRevoked(source: AgreementSourceRow, check: { reflection: (id: string, version: number | null) => boolean; run: (id: string) => boolean; condition: (id: string) => boolean }): boolean {
  if (source.kind === 'reflection') return !check.reflection(source.ref_id, source.ref_version);
  if (source.kind === 'condition') return !check.condition(source.ref_id);
  return !check.run(source.ref_id);
}

export function windowStatus(entry: AgreementRevision, sourceOk: boolean, start: string, end: string): AgreementWindowStatus {
  if (!entry.active) return 'retracted';
  if (!sourceOk) return 'source_revoked';
  if (entry.scope === 'temporary' && entry.ends_on !== null && entry.ends_on < start) return 'expired';
  if (entry.starts_on > end) return 'upcoming';
  if (!entry.carry_forward) return 'not_carried';
  return 'carried';
}

/** Window overlap of the agreement with the planning window [start, end]. */
export function overlapsWindow(entry: AgreementRevision, start: string, end: string): boolean {
  return entry.starts_on <= end && (entry.ends_on === null || entry.ends_on >= start);
}

export function carriedAgreement(entry: AgreementRevision): CarriedAgreement {
  return { id: entry.id, revision: entry.revision, statement: entry.statement,
    scope: entry.scope, starts_on: entry.starts_on, ends_on: entry.ends_on };
}
