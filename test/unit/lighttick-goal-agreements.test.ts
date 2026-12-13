import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryLightTickRepository } from '../../src/testing/in-memory-lighttick-repository.ts';
import { LightTickGoalService } from '../../src/modules/lighttick/lighttick-goal.service.ts';
import { GoalConditionsService } from '../../src/modules/lighttick/goal-context/goal-conditions.service.ts';
import { GoalAgreementsService, resolveCarriedAgreements } from '../../src/modules/lighttick/goal-context/goal-agreements.service.ts';
import { planningConditionContext } from '../../src/modules/lighttick/goal-context/confirmed-conditions.ts';
import type { LightTickReflectionRow } from '../../src/modules/lighttick/lighttick-reflection.service.ts';
import { ApplicationError } from '../../src/shared/errors.ts';

const owner = { appId: 'lighttick', userId: 'agreement-owner' } as const;
const clock = () => new Date('2026-12-01T00:00:00Z');
const week1 = { start: '2026-12-01', end: '2026-12-07' };
const week2 = { start: '2026-12-08', end: '2026-12-14' };

async function setup() {
  const r = new InMemoryLightTickRepository();
  const goal = await new LightTickGoalService(r, clock).create(owner, { title: 'Learn', constraints: {} });
  return { r, goal, service: new GoalAgreementsService(r, clock) };
}

function reflectionRow(id: string, goalId: string, version: number): LightTickReflectionRow {
  return { ...owner, id, goalId, periodStart: '2026-11-24', periodEnd: '2026-11-30',
    content: 'A reviewed weekly reflection excerpt.', nextAction: 'Next action.', version,
    createdAt: '2026-11-30T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z' };
}

test('temporary agreements expire with their window while ongoing ones carry across business weeks', async () => {
  const { r, goal, service } = await setup();
  await service.confirm(owner, goal.id, 'agreement-temporary', {
    id: 'agreement-temp', base_version: goal.version, source_kind: 'next_week_advice', source_ref_id: 'lighttick_run_advice',
    statement: 'Temporarily reduce to 30 minutes a day.', scope: 'temporary', starts_on: week1.start, ends_on: week1.end,
    carry_forward: true, reason: 'Overtime week.',
  });
  await service.confirm(owner, goal.id, 'agreement-ongoing', {
    id: 'agreement-ongo', base_version: goal.version + 1, source_kind: 'next_week_advice', source_ref_id: 'lighttick_run_advice',
    statement: 'Keep one feedback session a week.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
    carry_forward: true, reason: 'Confirmed cadence.',
  });
  const first = await resolveCarriedAgreements(r, owner, goal.id, week1);
  assert.deepEqual(first.carried.map(a => a.id).sort(), ['agreement-ongo', 'agreement-temp']);
  const second = await resolveCarriedAgreements(r, owner, goal.id, week2);
  assert.deepEqual(second.carried.map(a => a.id), ['agreement-ongo']);
  const statuses = new Map(second.statuses.map(s => [s.id, s.status]));
  assert.equal(statuses.get('agreement-temp'), 'expired');
  assert.equal(statuses.get('agreement-ongo'), 'carried');
});

test('retraction stops future drafts while confirmed history stays readable along its source', async () => {
  const { r, goal, service } = await setup();
  await r.saveReflection(reflectionRow('lighttick_reflect1', goal.id, 1));
  await service.confirm(owner, goal.id, 'agreement-retractable', {
    id: 'agreement-retract', base_version: goal.version, source_kind: 'reflection', source_ref_id: 'lighttick_reflect1', source_ref_version: 1,
    statement: 'Study with the phone in another room.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
    carry_forward: true, reason: 'Confirmed in review.',
  });
  await service.retract(owner, goal.id, 'agreement-retract-key', {
    id: 'agreement-retract', base_version: goal.version + 1, base_revision: 1, reason: 'Needs rethinking.',
  });
  const resolved = await resolveCarriedAgreements(r, owner, goal.id, week2);
  assert.deepEqual(resolved.carried, []);
  assert.equal(resolved.statuses.find(s => s.id === 'agreement-retract')?.status, 'retracted');
  const list = await service.list(owner, goal.id, week2);
  const entry = list.agreements.find(a => a.id === 'agreement-retract');
  assert.equal(entry!.revisions.length, 2);
  assert.equal(entry!.revisions[0].statement, 'Study with the phone in another room.');
  assert.equal(entry!.revisions[1].active, false);
  assert.equal(entry!.revisions[1].statement, entry!.revisions[0].statement);
  assert.equal(entry!.window_status, 'retracted');
  // 撤回后：钉住旧修订 → 422「已被撤回」；钉住当前（撤回）修订 → 422「已撤回」。都不再是「已被更正」。
  await assert.rejects(
    () => resolveCarriedAgreements(r, owner, goal.id, week2, { refs: [{ id: 'agreement-retract', revision: 1 }] }),
    (error: ApplicationError) => error.statusCode === 422 && /withdrawn/.test(error.message));
  await assert.rejects(
    () => resolveCarriedAgreements(r, owner, goal.id, week2, { refs: [{ id: 'agreement-retract', revision: 2 }] }),
    (error: ApplicationError) => error.statusCode === 422 && /retracted/.test(error.message));
});

test('corrected agreements supersede stale draft references and keep the correction link', async () => {
  const { r, goal, service } = await setup();
  await new GoalConditionsService(r, clock).confirm(owner, goal.id, 'condition-for-agreement', {
    id: 'condition-one', base_version: goal.version, condition_version: 0, scope: 'ongoing', starts_on: week1.start,
    ends_on: null, daily_minutes: 60, active: true, reason: 'Confirmed daily budget.',
  });
  await service.confirm(owner, goal.id, 'agreement-correctable', {
    id: 'agreement-correct', base_version: goal.version + 1, source_kind: 'condition', source_ref_id: 'condition-one', source_ref_version: 1,
    statement: 'One deep work block before email.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
    carry_forward: true, reason: 'Confirmed in review.',
  });
  await service.correct(owner, goal.id, 'agreement-correct-key', {
    id: 'agreement-correct', base_version: goal.version + 2, base_revision: 1,
    statement: 'One deep work block before chat.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
    carry_forward: true, reason: 'Wording fix.',
  });
  await assert.rejects(
    () => resolveCarriedAgreements(r, owner, goal.id, week1, { refs: [{ id: 'agreement-correct', revision: 1 }] }),
    (error: ApplicationError) => error.statusCode === 409 && /corrected agreement revision/.test(error.message));
  const ok = await resolveCarriedAgreements(r, owner, goal.id, week1, { refs: [{ id: 'agreement-correct', revision: 2 }] });
  assert.deepEqual(ok.carried.map(a => a.statement), ['One deep work block before chat.']);
  const list = await service.list(owner, goal.id);
  const entry = list.agreements.find(a => a.id === 'agreement-correct');
  assert.equal(entry!.current_revision, 2);
  assert.equal(entry!.revisions[1].corrects_revision, 1);
});

test('source de-authorization stops carrying and unknown exclusions fail loudly', async () => {
  const { r, goal, service } = await setup();
  await r.saveReflection(reflectionRow('lighttick_reflect2', goal.id, 1));
  await service.confirm(owner, goal.id, 'agreement-sourced', {
    id: 'agreement-source', base_version: goal.version, source_kind: 'reflection', source_ref_id: 'lighttick_reflect2', source_ref_version: 1,
    statement: 'Read the chapter before exercises.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
    carry_forward: true, reason: 'From the reviewed reflection.',
  });
  assert.equal((await resolveCarriedAgreements(r, owner, goal.id, week1)).carried.length, 1);
  await r.saveReflection(reflectionRow('lighttick_reflect2', goal.id, 2), 1);
  const afterEdit = await resolveCarriedAgreements(r, owner, goal.id, week1);
  assert.deepEqual(afterEdit.carried, []);
  assert.equal(afterEdit.statuses.find(s => s.id === 'agreement-source')?.status, 'source_revoked');
  await assert.rejects(
    () => resolveCarriedAgreements(r, owner, goal.id, week1, { excluded: ['agreement-unknown'] }),
    (error: ApplicationError) => error.statusCode === 422);
  await assert.rejects(
    () => service.confirm(owner, goal.id, 'agreement-bad-source', {
      id: 'agreement-nosrc', base_version: goal.version + 1, source_kind: 'reflection', source_ref_id: 'lighttick_missing', source_ref_version: 1,
      statement: 'Something unbacked.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
      carry_forward: true, reason: 'No source.',
    }),
    (error: ApplicationError) => error.statusCode === 422);
});

test('AI interpretation needs its own authorization, is labeled separately, and never carries', async () => {
  const { r, goal, service } = await setup();
  await assert.rejects(
    () => service.confirm(owner, goal.id, 'agreement-ai-unauthorized', {
      id: 'agreement-ai', base_version: goal.version, source_kind: 'next_week_advice', source_ref_id: 'lighttick_run_advice',
      statement: 'Short sessions on busy days.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
      carry_forward: true, ai_interpretation: 'AI thinks this reflects perfectionism.', reason: 'Confirmed in review.',
    }),
    (error: ApplicationError) => error.statusCode === 422 && /authorization/.test(error.message));
  await service.confirm(owner, goal.id, 'agreement-ai-authorized', {
    id: 'agreement-ai', base_version: goal.version, source_kind: 'next_week_advice', source_ref_id: 'lighttick_run_advice',
    statement: 'Short sessions on busy days.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
    carry_forward: true, ai_interpretation: 'AI thinks this reflects perfectionism.', ai_interpretation_authorized: true,
    reason: 'Confirmed in review.',
  });
  const resolved = await resolveCarriedAgreements(r, owner, goal.id, week1);
  assert.equal(resolved.carried.length, 1);
  assert.equal(JSON.stringify(resolved.carried).includes('perfectionism'), false);
  const constraints = planningConditionContext(await r.getGoal(owner, goal.id)!, {}, 'UTC');
  assert.equal(JSON.stringify(constraints).includes('confirmed_coach_agreements'), false);
  assert.equal(JSON.stringify(constraints).includes('perfectionism'), false);
});

test('agreements are goal-scoped, and one idempotency key replays without a second revision', async () => {
  const { r, goal, service } = await setup();
  const other = await new LightTickGoalService(r, clock).create(owner, { title: 'Other', constraints: {} });
  const input = {
    id: 'agreement-shared', base_version: goal.version, source_kind: 'next_week_advice', source_ref_id: 'lighttick_run_advice',
    statement: 'Close the day by planning tomorrow.', scope: 'ongoing', starts_on: week1.start, ends_on: null,
    carry_forward: true, reason: 'Confirmed in review.',
  };
  await service.confirm(owner, goal.id, 'agreement-repeat-key', input);
  await service.confirm(owner, goal.id, 'agreement-repeat-key', input);
  assert.equal((await service.list(owner, goal.id)).agreements[0].revisions.length, 1);
  await assert.rejects(
    () => service.confirm(owner, goal.id, 'agreement-other-key', { ...input, base_version: goal.version + 1 }),
    (error: ApplicationError) => error.statusCode === 409);
  assert.deepEqual((await resolveCarriedAgreements(r, owner, other.id, week1)).carried, []);
  assert.deepEqual((await service.list(owner, other.id)).agreements, []);
});
