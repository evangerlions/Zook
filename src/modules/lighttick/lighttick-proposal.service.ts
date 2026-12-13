import { assertScheduledCapacity, conditionsFingerprint } from "./goal-context/confirmed-conditions.ts";
import { resolveGoalConditions } from "./goal-context/resolve-conditions.ts";
import { assertWeeklyPlanningCapacity } from "./planning/weekly-capacity.ts";
import { subjectIdForPlan } from "./planning/goal-subjects.ts";
import type { LightTickRepository } from "./lighttick.repository.ts";
import type { LightTickChangeProposalRow, LightTickExecutionEventRow, LightTickOwner, LightTickPlanRow, LightTickTaskRow } from "./lighttick.types.ts";
import { assertProposalActionable, transitionPlan, transitionProposal, transitionTask } from "./lighttick-state-machines.ts";
import { aggregateExecutionFacts, evaluateFeedbackRules } from "./lighttick-execution-facts.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { randomId } from "../../shared/utils.ts";
import { taskAwaitingExternalInput, taskRemainingEstimate } from "./lighttick-task-progress.ts";
import { PROPOSAL_UNDO_RECEIPT, proposalUndoAvailability, recordEstimateUndo, undoAppliedEstimate } from "./planning/proposal-undo.ts";

type ProposalDiff =
  | { action: "update_task"; task_id: string; title?: string; estimated_minutes?: number }
  | { action: "cancel_task"; task_id: string }
  | { action: "defer_task"; task_id: string; scheduled_for: string };

export interface ProposalAcceptanceSelection { acceptedDiffIndices?: number[]; editedDiffs?: unknown[]; }

/** G7 撤销快照：接受时记录变更前值、应用后计划与条件指纹，撤销据此原子回退。 */
export interface ProposalUndoBefore {
  task_id: string; status: string; scheduled_for: string | null;
  title: string; estimated_minutes: number | null;
}
export interface ProposalApplication {
  proposal_id: string; applied_at: string; conditions_fingerprint: string;
  before: ProposalUndoBefore[];
}

export interface FromFactsProposalResult {
  proposals: LightTickChangeProposalRow[];
  suppressed?: "duplicate_pending" | "rejection_dampening";
}

export class LightTickProposalService {
  constructor(private readonly repository: LightTickRepository, private readonly clock = () => new Date()) {}

  /**
   * W13-14: evidence-driven proactive proposal. Turns deterministic rule
   * outputs into a pending change proposal with transparent evidence. Never
   * fires when the active plan already has a pending proposal, and backs off
   * after >= 3 rejections in the last 7 days (user rejects control proactivity).
   */
  async proposeFromFacts(owner: LightTickOwner, goalId: string): Promise<FromFactsProposalResult> {
    const goal = await this.repository.getGoal(owner, goalId);
    if (!goal) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Goal was not found.");
    const plan = (await this.repository.listPlans(owner, goalId))
      .find(candidate => candidate.status === "active" && candidate.source !== "learning_schedule");
    if (!plan) return { proposals: [] };
    const pending = (await this.repository.listProposals(owner, plan.id)).find(proposal => proposal.status === "pending");
    if (pending) return { proposals: [], suppressed: "duplicate_pending" };
    const rejectedRecently = (await this.repository.listProposals(owner))
      .filter(proposal => proposal.status === "rejected" && proposal.decidedAt &&
        Date.parse(proposal.decidedAt) >= this.clock().getTime() - 7 * 86_400_000);
    if (rejectedRecently.length >= 3) return { proposals: [], suppressed: "rejection_dampening" };

    const profile = await this.repository.getProfile(owner);
    const events = await this.repository.listExecutionEvents(owner);
    const facts = aggregateExecutionFacts(events, profile?.timezone ?? "Asia/Shanghai");
    const ruleOutputs = evaluateFeedbackRules(facts);
    const tasks = await this.repository.listTasks(owner, plan.id);
    const diffs = this.buildFactsDiffs(facts, ruleOutputs, tasks);
    if (diffs.length === 0) return { proposals: [] };

    const timestamp = this.clock().toISOString();
    const expiresAt = new Date(this.clock().getTime() + 7 * 86_400_000).toISOString();
    const rule = ruleOutputs.find(output => output.evidenceCount > 0);
    const proposal = await this.repository.saveProposal({ ...owner, id: randomId("lighttick_proposal"), planId: plan.id,
      basePlanVersion: plan.version, status: "pending",
      reason: this.factsReason(ruleOutputs, diffs),
      diff: diffs, impact: { source: "from_facts", rule_id: rule?.ruleId, evidence_count: rule?.evidenceCount,
        data_range: rule?.dataRange }, expiresAt, version: 1, createdAt: timestamp, updatedAt: timestamp });
    // G8 足迹事件：建议的生成归属 AI，供「生成→确认→应用→撤销」逐步追溯。
    await this.repository.saveExecutionEvents([{ ...owner, id: randomId("lighttick_event"), aggregateType: "proposal",
      aggregateId: proposal.id, eventType: "proposal_generated", aggregateVersion: proposal.version,
      payload: { event: "generated", actor: "ai", rule_id: rule?.ruleId, evidence_count: rule?.evidenceCount },
      occurredAt: timestamp, createdAt: timestamp }]);
    return { proposals: [proposal] };
  }

  private buildFactsDiffs(facts: ReturnType<typeof aggregateExecutionFacts>,
    ruleOutputs: ReturnType<typeof evaluateFeedbackRules>, tasks: LightTickTaskRow[]): ProposalDiff[] {
    const diffs: ProposalDiff[] = [];
    const touched = new Set<string>();
    const pendingByLineage = (lineage: string) => tasks.find(task => task.status === "pending" && !task.executionProgress &&
      (task.lineageId ?? task.id) === lineage);
    const skipRule = ruleOutputs.find(output => output.ruleId === "hypothesis.consecutive_skips");
    if (skipRule && typeof skipRule.facts.title === "string" && typeof skipRule.facts.count === "number") {
      const lineage = Object.entries(facts.maxConsecutiveSkipsByLineage)
        .find(([, group]) => group.title === skipRule.facts.title && group.count >= 2)?.[0];
      const task = lineage ? pendingByLineage(lineage) : undefined;
      if (task && !touched.has(task.id)) {
        diffs.push({ action: "cancel_task", task_id: task.id });
        touched.add(task.id);
      }
    }
    const biasRule = ruleOutputs.find(output => output.ruleId === "rule.time_estimation_bias"
      || output.ruleId === "hypothesis.time_estimation_bias");
    if (biasRule && typeof biasRule.facts.title === "string" && typeof biasRule.facts.deviation_minutes === "number"
      && typeof biasRule.facts.count === "number" && biasRule.facts.count >= 3) {
      const lineage = Object.entries(facts.byLineage).find(([, group]) => group.title === biasRule.facts.title)?.[0];
      const task = lineage ? pendingByLineage(lineage) : undefined;
      const ratio = typeof biasRule.facts.ratio === "number" ? biasRule.facts.ratio : 0;
      if (task && !touched.has(task.id) && Math.abs(ratio) >= 0.3 && task.estimatedMinutes !== null && task.estimatedMinutes > 0) {
        const adjustment = Math.round(biasRule.facts.deviation_minutes / biasRule.facts.count);
        const estimated = Math.min(1440, Math.max(1, task.estimatedMinutes + adjustment));
        if (estimated !== task.estimatedMinutes) {
          diffs.push({ action: "update_task", task_id: task.id, estimated_minutes: estimated });
          touched.add(task.id);
        }
      }
    }
    return diffs;
  }

  private factsReason(ruleOutputs: ReturnType<typeof evaluateFeedbackRules>, diffs: ProposalDiff[]): string {
    const first = ruleOutputs.find(output => output.ruleId === "hypothesis.consecutive_skips"
      || output.ruleId === "rule.time_estimation_bias" || output.ruleId === "hypothesis.time_estimation_bias");
    const summary = diffs.map(diff => diff.action === "cancel_task"
      ? "把连续卡住的任务移出本周" : "按实际耗时修正预计时长").join("，");
    return first ? `${first.message} 建议：${summary}。` : "基于近期执行事实的节奏调整建议。";
  }

  async accept(owner: LightTickOwner, proposalId: string, baseVersion: number, selection: ProposalAcceptanceSelection = {}) {
    const result = await this.repository.transaction(owner,async()=>{
      await this.repository.lockPlanningOwner(owner);
      return this.acceptLocked(owner,proposalId,baseVersion,selection);
    });
    if ("stale" in result) throw result.stale;
    return result;
  }
  private async acceptLocked(owner:LightTickOwner,proposalId:string,baseVersion:number,selection:ProposalAcceptanceSelection){
    const proposal = await this.require(owner, proposalId); assertProposalActionable(proposal.status as "pending", proposal.expiresAt, this.clock());
    if (proposal.version !== baseVersion) throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Proposal version is stale.");
    const plan = await this.repository.getPlan(owner, proposal.planId);
    if (!plan || plan.version !== proposal.basePlanVersion || plan.status !== "active") {
      await this.repository.saveProposal({ ...proposal, status: "superseded", decidedAt: this.clock().toISOString() }, proposal.version);
      return {stale:new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE", "Base plan changed before proposal acceptance.")};
    }
    if (plan.source === "learning_schedule")
      throw new ApplicationError(409, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Review scheduled lessons through the learning arrangement.");
    const goal=await this.repository.getGoal(owner,plan.goalId);
    if(goal&&!["active","draft"].includes(goal.status))throw new ApplicationError(409,"LIGHTTICK_STATE_TRANSITION_INVALID","Stopped goal history cannot accept an executable adjustment.");
    const offered = this.validateDiff(proposal.diff);
    const indices = selection.acceptedDiffIndices ?? offered.map((_, index) => index);
    if (!indices.length || new Set(indices).size !== indices.length || indices.some(index => !Number.isInteger(index) || index < 0 || index >= offered.length))
      throw new ApplicationError(400, "REQ_FIELD_INVALID", "Accepted proposal diff indices are invalid.");
    let diffs = indices.map(index => offered[index]!);
    if (selection.editedDiffs?.length) {
      const edited = this.validateDiff(selection.editedDiffs);
      const selectedTaskIds = new Set(diffs.map(item => item.task_id));
      if (edited.some(item => !selectedTaskIds.has(item.task_id)) || new Set(edited.map(item => item.task_id)).size !== edited.length)
        throw new ApplicationError(400, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Edited diffs must target selected proposal tasks.");
      diffs = diffs.map(item => edited.find(candidate => candidate.task_id === item.task_id) ?? item);
    }
    const timestamp = this.clock().toISOString();
    const allTasks=await this.repository.listTasks(owner),targets=allTasks.filter(t=>t.planId===plan.id);
    const subjectId = subjectIdForPlan(plan);
    if(diffs.some(d=>!targets.some(t=>t.id===d.task_id&&["pending","in_progress","deferred"].includes(t.status))))throw new ApplicationError(409,"LIGHTTICK_PROPOSAL_STALE","A reviewed task became historical; preserve its facts and review the current work.");
    if (targets.some(task => task.executionProgress && diffs.some(diff => diff.task_id === task.id)))
      throw new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE", "The action has execution progress. Review its remaining work from the task.");
    if(goal){
      const projected = targets.filter(task => {
        const diff = diffs.find(item => item.task_id === task.id);
        return !taskAwaitingExternalInput(task) && (task.status === "pending" || task.status === "in_progress" ||
          task.status === "deferred" && diff?.action === "update_task") && diff?.action !== "cancel_task" && diff?.action !== "defer_task";
      }).map(task => {
        const diff = diffs.find(item => item.task_id === task.id);
        const initialEstimate = taskRemainingEstimate(task) ?? null;
        return { ...task, estimatedMinutes: diff?.action === "update_task" ? diff.estimated_minutes ?? initialEstimate : initialEstimate };
      });
      const replacing = new Set(targets.filter(t => t.status !== "completed").map(t => t.id));
      assertScheduledCapacity(await resolveGoalConditions(this.repository, owner, goal),projected,allTasks,replacing,(await this.repository.getProfile(owner))?.timezone??"UTC");
      const updated = new Set(diffs.filter(diff => diff.action === "update_task").map(diff => diff.task_id));
      await assertWeeklyPlanningCapacity(this.repository, owner,
        projected.filter(task => updated.has(task.id) && ["pending", "in_progress"].includes(task.status))
          .map(task => ({ ...task, sourceTaskId: task.id, ...(subjectId ? { subjectId } : {}) })),
        { existing: allTasks, replacing: new Set(diffs.map(diff => diff.task_id)) });
    }
    return await this.repository.transaction(owner, async () => {
      // G7 撤销快照：在写入前记录受影响任务的变更前值（新计划保存前必须成形，快照随之入库）。
      const before: ProposalUndoBefore[] = targets
        .filter(task => diffs.some(diff => diff.task_id === task.id))
        .map(task => ({ task_id: task.id, status: task.status, scheduled_for: task.scheduledFor,
          title: task.title, estimated_minutes: task.estimatedMinutes }));
      const newPlan: LightTickPlanRow = { ...plan, id: randomId("lighttick_plan"), status: "active",
        source: `proposal:${proposal.id}`, proposal: { parent_plan_id: plan.id, accepted_diff: diffs,
          ...(subjectId ? { subject_id: subjectId } : {}),
          ...(typeof plan.proposal.stage_id === "string" ? { stage_id: plan.proposal.stage_id } : {}),
          // G7 撤销快照：记录变更前值与有效条件，24 小时内可原子回退。
          application: { proposal_id: proposal.id, applied_at: timestamp,
            conditions_fingerprint: goal ? conditionsFingerprint(goal) : "",
            before } satisfies ProposalApplication },
        version: 1, createdAt: timestamp, updatedAt: timestamp };
      const supersededPlan = { ...plan, status: transitionPlan("active", "superseded"), updatedAt: timestamp };
      await this.repository.savePlan(supersededPlan,
        this.planWrite(supersededPlan, "plan_superseded", plan.version + 1, timestamp), plan.version);
      const savedPlan = await this.repository.savePlan(newPlan, {
        ...this.planWrite(newPlan, "plan_replanned", 1, timestamp),
        // G8 足迹事件：本人确认接受，归属 user。
        additionalEvents: [{ ...owner, id: randomId("lighttick_event"), aggregateType: "proposal", aggregateId: proposal.id,
          eventType: "proposal_confirmed", aggregateVersion: proposal.version + 1,
          payload: { event: "confirmed", actor: "user", decision: "accepted", plan_id: newPlan.id },
          occurredAt: timestamp, createdAt: timestamp }],
      });
      const tasks = await this.repository.listTasks(owner, plan.id); const updatedTasks: LightTickTaskRow[] = [];
      const single = diffs.length === 1 && diffs[0]?.action === "update_task" &&
        diffs[0].title === undefined && diffs[0].estimated_minutes !== undefined ? diffs[0] : undefined;
      const { [PROPOSAL_UNDO_RECEIPT]: _, ...proposalImpact } = proposal.impact;
      let undo;
      for (const task of tasks) {
        if (!["pending","in_progress"].includes(task.status) && !(task.status === "deferred" && diffs.some(d => d.task_id === task.id && d.action === "update_task"))) continue;
        const diff = diffs.find(item => item.task_id === task.id); let status = task.status; let scheduledFor = task.scheduledFor;
        let title = task.title; let estimatedMinutes = task.estimatedMinutes;
        if (diff?.action === "cancel_task") status = transitionTask(task.status as any, "cancelled");
        if (diff?.action === "defer_task") { status = transitionTask(task.status as any, "deferred"); scheduledFor = new Date(diff.scheduled_for).toISOString(); }
        if (diff?.action === "update_task") { title = diff.title?.trim() || title; estimatedMinutes = diff.estimated_minutes ?? estimatedMinutes; }
        const next = { ...task, planId: savedPlan.id, status, scheduledFor, title, estimatedMinutes, updatedAt: timestamp };
        const saved = await this.repository.saveTask(next, {
          event: { ...owner, id: randomId("lighttick_event"), aggregateType: "task", aggregateId: task.id,
            eventType: "proposal_applied", aggregateVersion: task.version + 1,
            payload: { proposal_id: proposal.id, diff, event: "applied", actor: "user" },
            occurredAt: timestamp, createdAt: timestamp },
          change: { ...owner, entityType: "task", entityId: task.id, entityVersion: task.version + 1,
            operation: "upsert", snapshot: { plan_id: savedPlan.id, status }, changedAt: timestamp },
        }, task.version);
        updatedTasks.push(saved);
        if (goal?.status === "active" && single?.task_id === task.id) {
          undo = await recordEstimateUndo(this.repository, owner, goal, savedPlan, task, saved, timestamp);
        }
      }
      const accepted = await this.repository.saveProposal({ ...proposal,
        status: transitionProposal("pending", "accepted"), decidedAt: timestamp, updatedAt: timestamp,
        impact: { ...proposalImpact, applied_plan_id: savedPlan.id, ...(undo ? { [PROPOSAL_UNDO_RECEIPT]: undo } : {}) },
      }, proposal.version);
      return { proposal: accepted, plan: savedPlan, tasks: updatedTasks };
    });
  }

  async undoAvailability(owner: LightTickOwner, proposal: LightTickChangeProposalRow) {
    // 两套撤销实现合并后共用一个入口：defer_task 排期调整按接受快照回退（G7），
    // 其余形态走单动作工时回滚（undo_receipt）。可用性按提案形态分流，状态词保持同一组。
    if (proposal.diff.some(diff => (diff as { action?: string } | null)?.action === "defer_task")) {
      if (proposal.status === "undone") return { state: "undone" as const };
      return proposal.status === "accepted" ? { state: "available" as const } : undefined;
    }
    return proposalUndoAvailability(this.repository, owner, proposal, this.clock());
  }

  async undo(owner: LightTickOwner, proposalId: string, baseVersion: number) {
    return await this.repository.transaction(owner, async () => {
      await this.repository.lockPlanningOwner(owner);
      const proposal = await this.require(owner, proposalId);
      if (proposal.version !== baseVersion) throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Proposal version is stale.");
      if (proposal.diff.some(diff => (diff as { action?: string } | null)?.action === "defer_task"))
        return this.undoLocked(owner, proposalId, baseVersion);
      return { proposal: await undoAppliedEstimate(this.repository, owner, proposal, this.clock()), tasks: [] as LightTickTaskRow[] };
    });
  }

  async reject(owner: LightTickOwner, proposalId: string, baseVersion: number) {
    const proposal = await this.require(owner, proposalId); assertProposalActionable(proposal.status as "pending", proposal.expiresAt, this.clock());
    const timestamp = this.clock().toISOString();
    const rejected = await this.repository.saveProposal({ ...proposal, status: transitionProposal("pending", "rejected"),
      decidedAt: timestamp, updatedAt: timestamp }, baseVersion);
    // G8 足迹事件：本人决定（拒绝）同样留痕，与接受可区分。
    await this.repository.saveExecutionEvents([{ ...owner, id: randomId("lighttick_event"), aggregateType: "proposal",
      aggregateId: proposal.id, eventType: "proposal_confirmed", aggregateVersion: rejected.version,
      payload: { event: "confirmed", actor: "user", decision: "rejected" }, occurredAt: timestamp, createdAt: timestamp }]);
    return rejected;
  }
  async expire(owner: LightTickOwner, proposalId: string) {
    const proposal = await this.require(owner, proposalId);
    if (proposal.status !== "pending" || Date.parse(proposal.expiresAt) > this.clock().getTime()) return proposal;
    return await this.repository.saveProposal({ ...proposal, status: transitionProposal("pending", "expired"),
      decidedAt: this.clock().toISOString(), updatedAt: this.clock().toISOString() }, proposal.version);
  }

  /**
   * G7 提案撤销（v1 白名单：defer_task 排期调整）。
   *
   * 硬边界：仅「任务未开始」可撤销；24 小时窗口；规划条件未变化；当前计划仍是接受时创建的计划；
   * 只回退本次提案改过的字段，计划谱系与事件账本全部保留。任一条件不满足给 409 + 可直接展示的原因，
   * 并指路「生成反向提案」。同幂等键重放在路由层复用结果，不会二次撤销。
   */
  private async undoLocked(owner: LightTickOwner, proposalId: string, baseVersion: number) {
    const proposal = await this.require(owner, proposalId);
    if (proposal.status === "undone")
      throw new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE", "这条调整已经撤销过了，历史里保留了撤销记录。");
    if (proposal.status !== "accepted")
      throw new ApplicationError(409, "LIGHTTICK_STATE_TRANSITION_INVALID", "这条提案还没有被接受；只有已接受的调整可以撤销。");
    if (proposal.version !== baseVersion) throw new ApplicationError(409, "LIGHTTICK_VERSION_CONFLICT", "Proposal version is stale.");
    if (proposal.diff.some(diff => (diff as { action?: string } | null)?.action !== "defer_task"))
      throw new ApplicationError(409, "LIGHTTICK_PLAN_CONSTRAINT_FAILED",
        "这类调整暂不支持一键撤销；可以生成一条反向提案，把排期改回原样。");
    const basePlan = await this.repository.getPlan(owner, proposal.planId);
    if (!basePlan) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Change proposal was not found.");
    const plans = await this.repository.listPlans(owner, basePlan.goalId);
    const appliedPlan = plans.find(plan => plan.source === `proposal:${proposal.id}`);
    if (!appliedPlan || appliedPlan.status !== "active")
      throw new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE",
        "这条调整之后又生成了新的安排，不能直接撤销；可以生成一条反向提案恢复原排期。");
    const application = (appliedPlan.proposal as { application?: ProposalApplication }).application;
    if (!application || !Array.isArray(application.before) || application.before.length === 0)
      throw new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE",
        "这条调整缺少撤销所需的原始排期记录；可以生成一条反向提案恢复原排期。");
    if (this.clock().getTime() > Date.parse(application.applied_at) + 24 * 3_600_000)
      throw new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE",
        "撤销有效期是接受后 24 小时，这条调整已经超时；可以生成一条反向提案恢复原排期。");
    const goal = await this.repository.getGoal(owner, basePlan.goalId);
    // 空字符串指纹=接受时确实没有生效条件；缺字段的历史快照不做条件比较（上面的快照检查已挡住）。
    if (goal && typeof application.conditions_fingerprint === "string"
      && conditionsFingerprint(goal) !== application.conditions_fingerprint)
      throw new ApplicationError(409, "LIGHTTICK_PLAN_CONSTRAINT_FAILED",
        "这条调整依据的规划条件已经变化，直接撤销可能影响已确认的安排；可以生成一条反向提案。");
    const tasks = await this.repository.listTasks(owner, appliedPlan.id);
    for (const before of application.before) {
      const task = tasks.find(candidate => candidate.id === before.task_id);
      if (!task)
        throw new ApplicationError(409, "LIGHTTICK_PROPOSAL_STALE",
          "受影响的任务已经不在当前安排里；可以生成一条反向提案恢复原排期。");
      if (task.executionProgress || !["pending", "deferred"].includes(task.status))
        throw new ApplicationError(409, "LIGHTTICK_STATE_TRANSITION_INVALID",
          "有任务已经开始或完成，不能再撤销这条调整；请在任务里处理剩余安排，或生成一条反向提案。");
    }
    const timestamp = this.clock().toISOString();
    const restored: LightTickTaskRow[] = [];
    for (const before of application.before) {
      const task = tasks.find(candidate => candidate.id === before.task_id)!;
      const next: LightTickTaskRow = { ...task, status: before.status, scheduledFor: before.scheduled_for,
        title: before.title, estimatedMinutes: before.estimated_minutes, updatedAt: timestamp };
      restored.push(await this.repository.saveTask(next, {
        event: { ...owner, id: randomId("lighttick_event"), aggregateType: "task", aggregateId: task.id,
          eventType: "proposal_undone", aggregateVersion: task.version + 1,
          payload: { proposal_id: proposal.id, diff: null, event: "undone", actor: "user",
            restored: { status: before.status, scheduled_for: before.scheduled_for } },
          occurredAt: timestamp, createdAt: timestamp },
        change: { ...owner, entityType: "task", entityId: task.id, entityVersion: task.version + 1,
          operation: "upsert", snapshot: { plan_id: task.planId, status: before.status }, changedAt: timestamp },
      }, task.version));
    }
    const undone = await this.repository.saveProposal({ ...proposal,
      status: transitionProposal("accepted", "undone"), updatedAt: timestamp }, proposal.version);
    // G8 足迹事件：撤销归属 user；账本同时保留应用与撤销两条记录。
    await this.repository.saveExecutionEvents([{ ...owner, id: randomId("lighttick_event"), aggregateType: "proposal",
      aggregateId: proposal.id, eventType: "proposal_undone", aggregateVersion: undone.version,
      payload: { event: "undone", actor: "user", restored_tasks: restored.map(task => task.id) },
      occurredAt: timestamp, createdAt: timestamp }]);
    return { proposal: undone, tasks: restored };
  }
  private async require(owner: LightTickOwner, id: string) {
    const proposal = await this.repository.getProposal(owner, id);
    if (!proposal) throw new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "Change proposal was not found.");
    return proposal;
  }
  private validateDiff(value: unknown[]): ProposalDiff[] {
    const diffs = value as ProposalDiff[];
    for (const diff of diffs) {
      if (!diff || !["update_task", "cancel_task", "defer_task"].includes(diff.action) || !diff.task_id) {
        throw new ApplicationError(400, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Proposal contains an unsupported diff.");
      }
      if (diff.action === "defer_task" && Number.isNaN(Date.parse(diff.scheduled_for)))
        throw new ApplicationError(400, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Proposal defer date is invalid.");
      if (diff.action === "update_task" && diff.estimated_minutes !== undefined &&
        (!Number.isInteger(diff.estimated_minutes) || diff.estimated_minutes < 1 || diff.estimated_minutes > 1440))
        throw new ApplicationError(400, "LIGHTTICK_PLAN_CONSTRAINT_FAILED", "Proposal duration is invalid.");
    }
    return diffs;
  }
  private planWrite(plan: LightTickPlanRow, eventType: string, version: number, timestamp: string) {
    return { event: { appId: plan.appId, userId: plan.userId, id: randomId("lighttick_event"), aggregateType: "plan",
      aggregateId: plan.id, eventType, aggregateVersion: version, payload: {}, occurredAt: timestamp, createdAt: timestamp },
      change: { appId: plan.appId, userId: plan.userId, entityType: "plan", entityId: plan.id,
        entityVersion: version, operation: "upsert" as const, snapshot: { status: plan.status }, changedAt: timestamp } };
  }
}
