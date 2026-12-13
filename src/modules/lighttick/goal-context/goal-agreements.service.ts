import type { LightTickRepository } from '../lighttick.repository.ts';
import type { LightTickGoalRow, LightTickOwner } from '../lighttick.types.ts';
import { ApplicationError } from '../../../shared/errors.ts';
import { randomId } from '../../../shared/utils.ts';
import { ManualPlanningService } from '../manual/manual-planning.service.ts';
import { conditionHistory } from './confirmed-conditions.ts';
import {
  agreementCreation, agreementCorrection, agreementHistory, agreementRetraction, agreementsValue,
  carriedAgreement, latestAgreements, overlapsWindow, sourceRevoked, windowStatus,
  type AgreementRevision, type CarriedAgreement,
} from './agreements.ts';

async function saveReviewedAgreement(repository: LightTickRepository, owner: LightTickOwner,
  current: LightTickGoalRow, row: AgreementRevision, eventType: string, now: string) {
  const constraints = { ...current.constraints, confirmed_coach_agreements: agreementsValue(current, row) };
  const version = current.version + 1;
  const goal = await repository.saveGoal({ ...current, constraints, updatedAt: now }, {
    event: { ...owner, id: randomId("lighttick_event"), aggregateType: "goal", aggregateId: current.id,
      eventType, aggregateVersion: version,
      payload: { agreement_id: row.id, agreement_revision: row.revision, scope: row.scope,
        source_kind: row.source_kind, active: row.active, corrects_revision: row.corrects_revision },
      occurredAt: now, createdAt: now },
    change: { ...owner, entityType: "goal", entityId: current.id, entityVersion: version, operation: "upsert",
      snapshot: { id: current.id, title: current.title, status: current.status, constraints, version }, changedAt: now },
  }, current.version);
  // 双写：goal context 镜像 constraints（读仍走 goals.constraints）
  await repository.saveGoalContext({ appId: owner.appId, userId: owner.userId, goalId: current.id,
    desiredOutcome: {}, currentLevel: {}, deadline: {}, weeklyAvailableMinutes: {},
    constraints: goal.constraints, version: 1, createdAt: now, updatedAt: now });
  return goal;
}

export interface AgreementWindow { start: string; end: string }

/** Confirmed cross-cycle agreements live in the goal audit trail; AI interpretation stays separately marked. */
export class GoalAgreementsService {
  constructor(readonly repository: LightTickRepository, readonly clock = () => new Date(), readonly assertActive: () => Promise<void> = async () => { }) { }
  private async goal(owner: LightTickOwner, id: string) {
    const goal = await this.repository.getGoal(owner, id);
    if (!goal)
      throw new ApplicationError(404, 'LIGHTTICK_RESOURCE_NOT_FOUND', 'Goal was not found.');
    return goal;
  }
  private async sourceChecks(owner: LightTickOwner, goal: LightTickGoalRow) {
    const reflections = new Map((await this.repository.listReflections(owner)).map(r => [r.id, r]));
    const conditionIds = new Set(conditionHistory(goal).filter(v => v.active).map(v => v.id));
    return {
      reflection: (id: string, version: number | null) => {
        const row = reflections.get(id);
        return !!row && row.goalId === goal.id && (version === null || row.version === version);
      },
      condition: (id: string) => conditionIds.has(id),
      run: (id: string) => true, // Advice-run receipts are immutable once decided; they cannot be revoked.
    };
  }
  async list(owner: LightTickOwner, id: string, window?: AgreementWindow) {
    const goal = await this.goal(owner, id);
    const history = agreementHistory(goal);
    const checks = await this.sourceChecks(owner, goal);
    const chains = new Map<string, AgreementRevision[]>();
    for (const revision of history) {
      const chain = chains.get(revision.id) ?? [];
      chain.push(revision);
      chains.set(revision.id, chain);
    }
    return {
      goal_id: goal.id,
      agreements: [...chains.entries()].sort((a, b) => a[1][0].sequence - b[1][0].sequence).map(([, revisions]) => {
        const current = revisions[revisions.length - 1];
        const sourceOk = !sourceRevoked(
          { kind: current.source_kind, ref_id: current.source_ref_id, ref_version: current.source_ref_version }, checks);
        return {
          id: current.id, current_revision: current.revision,
          revisions,
          ...(window ? { window_status: windowStatus(current, sourceOk, window.start, window.end) } : {}),
        };
      }),
    };
  }
  async confirm(owner: LightTickOwner, id: string, key: string, input: Record<string, unknown>) {
    return new ManualPlanningService(this.repository, this.clock, this.assertActive)
      .operation(owner, key, 'goal-agreement:' + id, input, async () => {
        const current = await this.goal(owner, id), now = this.clock().toISOString();
        const row = agreementCreation(current, input, now);
        await this.assertSourceExists(owner, current, row);
        const goal = await saveReviewedAgreement(this.repository, owner, current, row, 'goal_agreement_confirmed', now);
        return { goal, agreement: row };
      });
  }
  async correct(owner: LightTickOwner, id: string, key: string, input: Record<string, unknown>) {
    return new ManualPlanningService(this.repository, this.clock, this.assertActive)
      .operation(owner, key, 'goal-agreement-correct:' + id, input, async () => {
        const current = await this.goal(owner, id), now = this.clock().toISOString();
        const row = agreementCorrection(current, input, now);
        const goal = await saveReviewedAgreement(this.repository, owner, current, row, 'goal_agreement_corrected', now);
        return { goal, agreement: row };
      });
  }
  async retract(owner: LightTickOwner, id: string, key: string, input: Record<string, unknown>) {
    return new ManualPlanningService(this.repository, this.clock, this.assertActive)
      .operation(owner, key, 'goal-agreement-retract:' + id, input, async () => {
        const current = await this.goal(owner, id), now = this.clock().toISOString();
        const row = agreementRetraction(current, input, now);
        const goal = await saveReviewedAgreement(this.repository, owner, current, row, 'goal_agreement_retracted', now);
        return { goal, agreement: row };
      });
  }
  /** A new agreement must name a source that exists today; later de-authorization is handled at read time. */
  private async assertSourceExists(owner: LightTickOwner, goal: LightTickGoalRow, row: AgreementRevision) {
    const checks = await this.sourceChecks(owner, goal);
    if (!sourceRevoked({ kind: row.source_kind, ref_id: row.source_ref_id, ref_version: row.source_ref_version }, checks))
      return;
    invalidSource();
  }
}

function invalidSource(): never {
  throw new ApplicationError(422, 'LIGHTTICK_PLAN_CONSTRAINT_FAILED',
    'Select an existing reviewed source for this agreement.');
}

export interface CarriedResolution {
  carried: CarriedAgreement[];
  statuses: { id: string; revision: number; status: ReturnType<typeof windowStatus> }[];
}

/**
 * Resolve which confirmed agreements a planning window inherits.
 * Temporary agreements expire with their window; ongoing ones carry within scope while the owner allows it.
 * `excluded` implements per-draft removal of advisory entries; `refs` pins exact revisions so stale drafts fail loudly.
 */
export async function resolveCarriedAgreements(repository: LightTickRepository, owner: LightTickOwner,
  goalId: string, window: AgreementWindow, options: {
    excluded?: string[]; refs?: { id: string; revision: number }[];
  } = {}): Promise<CarriedResolution> {
  const goal = await repository.getGoal(owner, goalId);
  if (!goal) throw new ApplicationError(404, 'LIGHTTICK_RESOURCE_NOT_FOUND', 'Goal was not found.');
  const history = agreementHistory(goal);
  const latest = latestAgreements(history);
  for (const id of options.excluded ?? [])
    if (!latest.has(id))
      throw new ApplicationError(422, 'LIGHTTICK_PLAN_CONSTRAINT_FAILED',
        'A removed or unknown agreement cannot be excluded; review the current agreements.');
  const reflections = new Map((await repository.listReflections(owner)).map(r => [r.id, r]));
  const conditionIds = new Set(conditionHistory(goal).filter(v => v.active).map(v => v.id));
  const checks = {
    reflection: (id: string, version: number | null) => {
      const row = reflections.get(id);
      return !!row && row.goalId === goal.id && (version === null || row.version === version);
    },
    condition: (id: string) => conditionIds.has(id),
    run: (_id: string) => true,
  };
  const statuses: CarriedResolution['statuses'] = [];
  const carried: CarriedAgreement[] = [];
  for (const [id, entry] of latest) {
    const sourceOk = !sourceRevoked({ kind: entry.source_kind, ref_id: entry.source_ref_id, ref_version: entry.source_ref_version }, checks);
    const status = windowStatus(entry, sourceOk, window.start, window.end);
    statuses.push({ id, revision: entry.revision, status });
    if (status !== 'carried' || !overlapsWindow(entry, window.start, window.end) ||
      (options.excluded ?? []).includes(id)) continue;
    carried.push(carriedAgreement(entry));
  }
  for (const ref of options.refs ?? []) {
    const entry = latest.get(ref.id);
    const status = statuses.find(s => s.id === ref.id)?.status;
    if (!entry)
      throw new ApplicationError(422, 'LIGHTTICK_PLAN_CONSTRAINT_FAILED',
        'A draft referenced an agreement that no longer exists; review the current agreements.');
    if (entry.revision !== ref.revision) {
      // 更正与撤回都会让旧引用过期：更正给出「已被更正」（409），撤回给出「已被撤回」（422），
      // 让「草案引用过期可解释」——用户能看出约定发生了什么，而不是笼统失败。
      const correctedChain = history.some(rev => rev.id === ref.id && rev.corrects_revision === ref.revision);
      if (correctedChain)
        throw new ApplicationError(409, 'LIGHTTICK_VERSION_CONFLICT',
          'A draft referenced a corrected agreement revision; review the current revision before planning.');
      throw new ApplicationError(422, 'LIGHTTICK_PLAN_CONSTRAINT_FAILED',
        'A draft referenced a withdrawn agreement revision; review the current agreements before planning.');
    }
    if (status !== 'carried')
      throw new ApplicationError(422, 'LIGHTTICK_PLAN_CONSTRAINT_FAILED',
        `A draft referenced an agreement that is ${status === 'expired' ? 'expired' : status === 'retracted' ? 'retracted'
          : status === 'source_revoked' ? 'no longer backed by its source' : 'not approved to carry forward'}; review the current agreements.`);
  }
  return { carried: carried.sort((a, b) => a.id.localeCompare(b.id)), statuses };
}
