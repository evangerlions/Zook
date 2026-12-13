import assert from "node:assert/strict";
import test from "node:test";
import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import { LightTickPlanService } from "../../src/modules/lighttick/lighttick-plan.service.ts";
import { LightTickProposalService } from "../../src/modules/lighttick/lighttick-proposal.service.ts";
import { GoalConditionsService } from "../../src/modules/lighttick/goal-context/goal-conditions.service.ts";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import type { LightTickExecutionEventRow, LightTickOwner, LightTickPlanRow, LightTickTaskRow } from "../../src/modules/lighttick/lighttick.types.ts";

const owner: LightTickOwner = { appId: "lighttick", userId: "alice" };

async function setup() {
  const repository = new InMemoryLightTickRepository();
  let now = new Date("2026-08-20T08:00:00Z");
  const clock = () => now;
  const advanceHours = (hours: number) => { now = new Date(now.getTime() + hours * 3_600_000); };
  const goal = await new LightTickGoalService(repository, clock).create(owner, { title: "Launch", constraints: {} });
  const plans = new LightTickPlanService(repository, clock);
  const proposed = await plans.createProposed(owner, { goalId: goal.id, granularity: "week",
    periodStart: "2026-08-20", periodEnd: "2026-08-27", source: "template",
    tasks: [{ title: "Write outline", estimatedMinutes: 30 }, { title: "Review draft", estimatedMinutes: 60 }] });
  const active = await plans.confirm(owner, proposed.id, 1);
  const service = new LightTickProposalService(repository, clock);
  async function makeProposal(id: string, diff: unknown[], plan: LightTickPlanRow = active.plan) {
    return repository.saveProposal({ ...owner, id, planId: plan.id,
      basePlanVersion: plan.version, status: "pending", reason: "节奏调整",
      diff, impact: {}, expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
      version: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() });
  }
  const originalTask = (index = 0): LightTickTaskRow => active.tasks[index]!;
  return { repository, active, service, goal, plans, makeProposal, originalTask, advanceHours, clock, now: () => now };
}

async function events(repository: InMemoryLightTickRepository, type: string): Promise<LightTickExecutionEventRow[]> {
  return (await repository.listExecutionEvents(owner)).filter(row => row.eventType === type);
}

test("接受后的排期调整在 24 小时内可撤销：恢复原排期并保留历史与事件", async () => {
  const { repository, service, active, makeProposal, originalTask } = await setup();
  const task = originalTask(0);
  const proposal = await makeProposal("proposal_undo_ok", [{ action: "defer_task", task_id: task.id, scheduled_for: "2026-08-26T09:00:00.000Z" }]);
  const accepted = await service.accept(owner, proposal.id, 1);
  const appliedTask = accepted.tasks.find(row => row.id === task.id)!;
  assert.equal(new Date(appliedTask.scheduledFor!).toISOString(), "2026-08-26T09:00:00.000Z");

  const undone = await service.undo(owner, proposal.id, accepted.proposal.version);
  assert.equal(undone.proposal.status, "undone");
  const restored = undone.tasks.find(row => row.id === task.id)!;
  assert.equal(restored.status, task.status);
  assert.equal(restored.scheduledFor, task.scheduledFor);
  assert.equal(restored.title, task.title);
  // 计划谱系保留：撤销不删除新计划，也不回滚已接受的事实。
  assert.equal((await repository.getPlan(owner, accepted.plan.id))?.status, "active");
  assert.equal((await repository.getProposal(owner, proposal.id))?.status, "undone");

  const confirmed = await events(repository, "proposal_confirmed");
  assert.ok(confirmed.some(row => row.payload.decision === "accepted" && row.payload.actor === "user"));
  const applied = await events(repository, "proposal_applied");
  assert.ok(applied.some(row => row.payload.event === "applied" && row.payload.actor === "user"));
  const reversal = await events(repository, "proposal_undone");
  assert.ok(reversal.some(row => row.payload.actor === "user" && row.aggregateId === proposal.id));

  await assert.rejects(service.undo(owner, proposal.id, undone.proposal.version),
    (error: any) => error.statusCode === 409 && /已经撤销过/.test(error.message));
});

test("白名单外的调整拒绝一键撤销，并指路反向提案", async () => {
  const { service, makeProposal, originalTask } = await setup();
  // 单动作工时改动走撤销回执（见 lighttick-e2e 的 estimate undo）；混排期与其它改动的提案仍在白名单外。
  const task = originalTask(0), other = originalTask(1);
  const proposal = await makeProposal("proposal_undo_mix", [
    { action: "defer_task", task_id: task.id, scheduled_for: "2026-08-26T09:00:00.000Z" },
    { action: "update_task", task_id: other.id, estimated_minutes: 15 }]);
  const accepted = await service.accept(owner, proposal.id, 1);
  await assert.rejects(service.undo(owner, proposal.id, accepted.proposal.version),
    (error: any) => error.statusCode === 409 && /反向提案/.test(error.message) && /不支持一键撤销/.test(error.message));
});

test("超过 24 小时撤销窗口与任务已开始都明确拒绝并给出出路", async () => {
  const { repository, service, advanceHours, makeProposal, originalTask } = await setup();
  // 任务已开始（24 小时窗口内）：按「任务未开始」硬边界拒绝。
  const task = originalTask(0);
  const started = await makeProposal("proposal_undo_started", [{ action: "defer_task", task_id: task.id, scheduled_for: "2026-08-26T09:00:00.000Z" }]);
  const acceptedStarted = await service.accept(owner, started.id, 1);
  const current = acceptedStarted.tasks.find(row => row.id === task.id)!;
  await repository.saveTask({ ...current, executionProgress: { started: true }, updatedAt: new Date().toISOString() }, {
    event: { ...owner, id: "ev_started", aggregateType: "task", aggregateId: task.id,
      eventType: "task_started", aggregateVersion: current.version + 1, payload: {},
      occurredAt: new Date().toISOString(), createdAt: new Date().toISOString() },
    change: { ...owner, entityType: "task", entityId: task.id, entityVersion: current.version + 1,
      operation: "upsert", changedAt: new Date().toISOString() },
  }, current.version);
  await assert.rejects(service.undo(owner, started.id, acceptedStarted.proposal.version),
    (error: any) => error.statusCode === 409 && /已经开始或完成/.test(error.message));

  // 超窗：接受时一切正常，25 小时后撤销按 24 小时有效期拒绝。
  const task2 = originalTask(1);
  const late = await makeProposal("proposal_undo_late", [{ action: "defer_task", task_id: task2.id, scheduled_for: "2026-08-26T09:00:00.000Z" }], acceptedStarted.plan);
  const acceptedLate = await service.accept(owner, late.id, 1);
  advanceHours(25);
  await assert.rejects(service.undo(owner, late.id, acceptedLate.proposal.version),
    (error: any) => error.statusCode === 409 && /24 小时/.test(error.message) && /反向提案/.test(error.message));
});

test("规划条件变化后拒绝直接撤销", async () => {
  const { repository, service, goal, makeProposal, originalTask } = await setup();
  const task = originalTask(0);
  const proposal = await makeProposal("proposal_undo_cond", [{ action: "defer_task", task_id: task.id, scheduled_for: "2026-08-26T09:00:00.000Z" }]);
  const accepted = await service.accept(owner, proposal.id, 1);
  const fresh = await repository.getGoal(owner, goal.id);
  await new GoalConditionsService(repository).confirm(owner, goal.id, "condition-1", {
    id: "condition-1", base_version: fresh!.version, condition_version: 0,
    scope: "temporary", starts_on: "2026-08-20", ends_on: "2026-08-27", daily_minutes: 20,
    active: true, reason: "加班周临时容量",
  });
  await assert.rejects(service.undo(owner, proposal.id, accepted.proposal.version),
    (error: any) => error.statusCode === 409 && /规划条件已经变化/.test(error.message));
});

test("接受后又应用新计划时撤销让路，历史提案缺快照给明确恢复路线", async () => {
  const { repository, service, goal, makeProposal, originalTask } = await setup();
  const task = originalTask(0);
  const first = await makeProposal("proposal_undo_shadowed", [{ action: "defer_task", task_id: task.id, scheduled_for: "2026-08-26T09:00:00.000Z" }]);
  const acceptedFirst = await service.accept(owner, first.id, 1);
  const second = await makeProposal("proposal_undo_second", [{ action: "defer_task", task_id: originalTask(1).id, scheduled_for: "2026-08-27T09:00:00.000Z" }], acceptedFirst.plan);
  await service.accept(owner, second.id, 1);
  await assert.rejects(service.undo(owner, first.id, acceptedFirst.proposal.version),
    (error: any) => error.statusCode === 409 && /新的安排/.test(error.message) && /反向提案/.test(error.message));

  // 无快照的历史提案（本功能上线前接受的调整）：给恢复路线而不是静默失败。
  const stamp = new Date().toISOString();
  await repository.saveProposal({ ...owner, id: "proposal_undo_legacy", planId: acceptedFirst.plan.id,
    basePlanVersion: acceptedFirst.plan.version, status: "accepted", reason: "历史调整",
    diff: [{ action: "defer_task", task_id: task.id, scheduled_for: "2026-08-26T09:00:00.000Z" }],
    impact: {}, expiresAt: "2026-08-27T00:00:00Z", decidedAt: stamp, version: 1, createdAt: stamp, updatedAt: stamp });
  await repository.savePlan({ ...owner, id: "plan_legacy", goalId: goal.id, granularity: "week",
    status: "active", source: "proposal:proposal_undo_legacy", periodStart: "2026-08-20", periodEnd: "2026-08-27",
    proposal: { parent_plan_id: acceptedFirst.plan.id,
      accepted_diff: [{ action: "defer_task", task_id: task.id, scheduled_for: "2026-08-26T09:00:00.000Z" }] },
    version: 1, createdAt: stamp, updatedAt: stamp }, {
    event: { ...owner, id: "ev_legacy", aggregateType: "plan", aggregateId: "plan_legacy",
      eventType: "plan_replanned", aggregateVersion: 1, payload: {}, occurredAt: stamp, createdAt: stamp },
    change: { ...owner, entityType: "plan", entityId: "plan_legacy", entityVersion: 1,
      operation: "upsert", changedAt: stamp },
  });
  await assert.rejects(service.undo(owner, "proposal_undo_legacy", 1),
    (error: any) => error.statusCode === 409 && /缺少撤销所需的原始排期记录/.test(error.message));
});
