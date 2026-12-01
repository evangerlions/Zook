import assert from "node:assert/strict";
import test, { after } from "node:test";
import { Pool } from "pg";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";
const connectionString = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!connectionString) throw new Error("Use a disposable LIGHTTICK_TEST_DATABASE_URL");
await runPostgresMigrations({ connectionString, log:()=>undefined });
const pool = new Pool({ connectionString, max:6 });
after(()=>pool.end());

import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import { LightTickPlanService } from "../../src/modules/lighttick/lighttick-plan.service.ts";
import { LightTickTaskService } from "../../src/modules/lighttick/lighttick-task.service.ts";
import { LightTickTodayService } from "../../src/modules/lighttick/lighttick-today.service.ts";
import { LightTickPlanningService } from "../../src/modules/lighttick/planning/planning.service.ts";
import { GoalRoadmapService, readGoalRoadmap } from "../../src/modules/lighttick/planning/goal-roadmap.ts";
import { sessionData } from "../../src/modules/lighttick/planning/planning-context.ts";
import { PlanningRoutineRunner } from "../../src/modules/lighttick/planning/planning-routine-runner.ts";
import { savePlannedRest } from "../../src/modules/lighttick/planning/planned-rest.ts";
import { saveGoalSubjectFixture } from "../support/lighttick-subject-plan-fixture.ts";
import { LightTickAiRunner } from "../../src/modules/lighttick/ai/lighttick-ai-runner.ts";
import { LIGHTTICK_AI_SCENES } from "../../src/modules/lighttick/ai/lighttick-ai-scenes.ts";
import type { LLMCompletionResult } from "../../src/services/llm-manager-types.ts";
const owner={appId:"lighttick" as const,userId:"planning-test"};
const clock=()=>new Date("2026-09-13T00:00:00Z");
async function setup() {
  const repository=new PostgresLightTickRepository(pool);
  await repository.deleteOwnerData(owner);
  const goal=await new LightTickGoalService(repository,clock).create(owner,{title:"做一个可运行的示例",constraints:{weekly_available_minutes:30}});
  const service=new LightTickPlanningService(repository,clock);
  const created=await service.command(owner,"create","create",undefined,{goal_id:goal.id});
  const ready=await service.command(owner,"context","context",created.session.id,{base_version:created.session.version,fields:{period_start:{value:"2026-09-13",source:"user"},period_end:{value:"2026-09-19",source:"confirmed"}}});
  return {repository,goal,service,session:ready.session};
}
function runner(repository: PostgresLightTickRepository, output: any = {tasks:[{title:"运行示例并保存结果",estimated_minutes:10}]}) {
  return new LightTickAiRunner(repository,{complete:async()=>{ if(output instanceof Error) throw output; return {provider:"fake",providerModel:"fake",text:JSON.stringify(output),usage:{totalTokens:10}}; }} as any,clock);
}
async function draft(f:Awaited<ReturnType<typeof setup>>,key="generate",instruction?:string) {
  const session=await f.service.get(owner,f.session.id);
  return await f.service.command(owner,key,"drafts",session.id,{base_version:session.version,context_revision:session.contextRevision,deep_planning:true,...(instruction?{instruction}:{})});
}
async function confirmInput(f:Awaited<ReturnType<typeof setup>>) {
  const session=await f.service.get(owner,f.session.id); const plan=await f.repository.getPlan(owner,session.draftPlanId!);
  return {base_version:session.version,context_revision:session.contextRevision,draft_plan_id:session.draftPlanId,plan_version:plan!.version};
}
test("session creation is replayable, isolated, and keeps explicit provenance",async()=>{
  const f=await setup(); const replay=await f.service.command(owner,"create","create",undefined,{goal_id:f.goal.id});
  assert.equal(replay.session.id,f.session.id); assert.equal(f.session.context.objective?.source,"imported");
  assert.equal(f.session.context.period_end?.source,"confirmed"); assert.equal(f.session.status,"ready");
  await assert.rejects(f.service.get({...owner,userId:"other"},f.session.id),{code:"LIGHTTICK_RESOURCE_NOT_FOUND"});
  await assert.rejects(f.service.command(owner,"create","create",undefined,{goal_id:"other"}),{code:"LIGHTTICK_IDEMPOTENCY_MISMATCH"});
});

test("long-range confirmation commits roadmap and first-week tasks once across repository instances", async () => {
  const f = await setup();
  const horizon = { starts_on: "2026-09-13", ends_on: "2026-10-12", weekly_available_minutes: 30 };
  await f.service.command(owner, "long-horizon", "context", f.session.id, { base_version: f.session.version, horizon });
  const generated = await draft(f);
  const result = await runner(f.repository, {
    tasks: [{ title: "记录基线", scheduled_for: "2026-09-13", estimated_minutes: 10, steps: ["运行并记录"], completion_criteria: "保存一份输出" }],
    framework: { rationale: "从可执行的基线起步",
      stages: [{ title: "完成原型", outcome_criteria: "演示可运行原型", starts_on: horizon.starts_on, ends_on: horizon.ends_on }],
      monthly_focus: [{ starts_on: horizon.starts_on, focus: "完成原型" }] },
  }).execute(owner, generated.run!.id, "week_plan");
  assert.equal(result.status, "succeeded");
  const freshRepository = new PostgresLightTickRepository(pool);
  const secondService = new LightTickPlanningService(freshRepository, clock);
  const input = await confirmInput(f);
  const failWrite = f.repository.saveTask.bind(f.repository);
  f.repository.saveTask = async () => { throw new Error("task write failed"); };
  await assert.rejects(f.service.command(owner, "confirm-horizon", "confirm", f.session.id, input), /task write failed/);
  assert.equal(readGoalRoadmap((await freshRepository.getGoal(owner, f.goal.id))!).stages.length, 0);
  f.repository.saveTask = failWrite;
  const confirmed = await Promise.all([
    f.service.command(owner, "confirm-horizon", "confirm", f.session.id, input),
    secondService.command(owner, "confirm-horizon", "confirm", f.session.id, input),
  ]);
  assert.deepEqual(sessionData(confirmed[0]!.session), sessionData(confirmed[1]!.session));
  const stages = readGoalRoadmap((await freshRepository.getGoal(owner, f.goal.id))!).stages;
  assert.equal(stages.length, 1);
  assert.equal(confirmed[0]?.session.stageId, stages[0]?.id);
  assert.equal((await freshRepository.listTasks(owner)).length, 1);
});

test("a recurring schedule rolls over once, respects rest and accepts reviewed dates", async () => {
  const f = await setup();
  const horizon = { starts_on: "2026-09-13", ends_on: "2026-10-12", weekly_available_minutes: 60 };
  await f.service.command(owner, "routine-horizon", "context", f.session.id, {
    base_version: f.session.version, horizon, routine: { weekdays: [2, 7], session_minutes: 30 },
  });
  const generated = await draft(f);
  const result = await runner(f.repository, { routine_templates: [
    { weekday: 2, title: "力量", steps: ["完成坐站"], completion_criteria: "记录实际时长" },
    { weekday: 7, title: "快走", steps: ["完成一段快走"], completion_criteria: "记录实际路线" },
  ] }).execute(owner, generated.run!.id, "week_plan");
  assert.equal(result.status, "succeeded");
  const input = await confirmInput(f);
  const confirmed = await f.service.command(owner, "confirm-routine", "confirm", f.session.id, input);
  assert.equal(confirmed.session.routineSchedule?.next_week, "2026-09-14");
  assert.deepEqual((await f.repository.listTasks(owner)).map(t => t.scheduledFor), ["2026-09-13"]);
  const fresh = new PostgresLightTickRepository(pool);
  let now = new Date("2026-09-13T09:00:00Z");
  const rollover = new PlanningRoutineRunner(f.repository, async () => true, async () => true, () => now);
  const duplicate = new PlanningRoutineRunner(fresh, async () => true, async () => true, () => now);
  const results = await Promise.all([rollover.runBatch(), duplicate.runBatch()]);
  assert.equal(results.reduce((sum, result) => sum + result.scheduled, 0), 1);
  assert.deepEqual((await fresh.listTasks(owner)).map(t => t.scheduledFor).sort(), ["2026-09-13", "2026-09-15", "2026-09-20"]);
  now = new Date("2026-09-15T09:00:00Z");
  const today = new LightTickTodayService(fresh, () => now);
  const [sessionTask] = (await today.get(owner)).executableTasks;
  assert.equal(sessionTask?.title, "力量");
  assert.equal(sessionTask?.completionCriteria, "记录实际时长");
  await new LightTickTaskService(fresh, () => now).command(owner, sessionTask!.id, sessionTask!.version, {
    action: "complete", actualMinutes: 25,
  });
  assert.equal((await today.get(owner)).completedTasks[0]?.id, sessionTask!.id);

  now = new Date("2026-09-18T00:00:00Z");
  await savePlannedRest(fresh, owner, now, { date: "2026-09-22", planned_rest: true, base_version: 0 });
  assert.equal((await rollover.runBatch()).blocked, 1);
  const adjustment = new LightTickPlanningService(fresh, () => now);
  const current = await adjustment.get(owner, f.session.id);
  assert.deepEqual(current.routineSchedule?.blocked_weeks, [{
    starts_on: "2026-09-21", code: "LIGHTTICK_PLANNED_REST_CONFLICT", dates: ["2026-09-22"],
  }]);
  const review = {
    base_version: current.version, review_week: "2026-09-21", replacement_dates: ["2026-09-23", "2026-09-27"],
  };
  const applied = await adjustment.command(owner, "review-routine", "routine", f.session.id, review);
  assert.deepEqual(applied.session.routineSchedule?.blocked_weeks, []);
  assert.deepEqual((await fresh.listTasks(owner)).map(t => t.scheduledFor).sort(),
    ["2026-09-13", "2026-09-15", "2026-09-20", "2026-09-23", "2026-09-27"]);
  await adjustment.command(owner, "pause-routine", "routine", f.session.id, { base_version: applied.session.version, paused: true });
  now = new Date("2026-09-25T00:00:00Z");
  assert.equal((await rollover.runBatch()).scheduled, 0);
});
test("stage-scoped session history filters before the limit and survives a new repository instance", async () => {
  const f = await setup();
  const roadmap = new GoalRoadmapService(f.repository, clock);
  const stage = { id: "implementation", title: "做一份能运行的例子", outcome_criteria: "能保存一次完整的运行结果",
    starts_on: null, ends_on: null };
  const goal = await new LightTickGoalService(f.repository, clock).create(owner, {
    title: "有边界的工具练习", targetDate: "2026-09-15", constraints: { weekly_available_minutes: 30 },
  });
  await roadmap.update(owner, goal.id, { base_version: 0, stages: [stage] });
  const scoped = await f.service.command(owner, "stage-scope", "create", undefined, { goal_id: goal.id, stage_id: stage.id });
  const later = new LightTickPlanningService(f.repository, () => new Date("2026-09-14"));
  await later.command(owner, "non-stage-scope", "create", undefined, { goal_id: goal.id });
  const reloaded = new LightTickPlanningService(new PostgresLightTickRepository(pool), clock);
  assert.equal((await reloaded.get(owner, scoped.session.id)).stageId, stage.id);
  assert.deepEqual((await reloaded.list(owner, "1", goal.id, stage.id)).map(item => [item.id, item.stageId]),
    [[scoped.session.id, stage.id]]);
  assert.deepEqual(await reloaded.list({ ...owner, userId: "another-user" }, "1", goal.id, stage.id), []);
  assert.equal(scoped.session.context.period_end?.value, "2026-09-15");
  await assert.rejects(reloaded.command(owner, "out-of-target", "context", scoped.session.id, {
    base_version: scoped.session.version, fields: { period_end: { value: "2026-09-16", source: "confirmed" } },
  }), { code: "LIGHTTICK_ROADMAP_STAGE_WINDOW" });
});
test("subject and stage session filters combine before pagination in PostgreSQL", async () => {
  const fixture = await setup();
  const stage = { id: "first-week", title: "第一周", outcome_criteria: "提交一份记录", starts_on: null, ends_on: null };
  await new GoalRoadmapService(fixture.repository, clock).update(owner, fixture.goal.id, { base_version: 0, stages: [stage] });
  const goal = (await fixture.repository.getGoal(owner, fixture.goal.id))!;
  await saveGoalSubjectFixture(fixture.repository, goal, ["speaking", "writing"].map(id => ({
    id, title: id, outcome_criteria: id + "成果", priority: "normal", weekly_minutes: 15, archived: false, latest_outcome: null,
  })), clock().toISOString());
  const create = async (service: LightTickPlanningService, key: string, subject_id: string, stage_id?: string) =>
    (await service.command(owner, key, "create", undefined, { goal_id: goal.id, subject_id, ...(stage_id ? { stage_id } : {}) })).session;
  const older = await create(fixture.service, "target", "writing", stage.id);
  const later = new LightTickPlanningService(fixture.repository, () => new Date("2026-09-14"));
  await create(later, "newer-subject", "speaking", stage.id);
  await create(later, "newer-stage", "writing");
  const reloaded = new LightTickPlanningService(new PostgresLightTickRepository(pool), clock);
  assert.equal((await reloaded.get(owner, older.id)).subjectId, "writing");
  assert.deepEqual((await reloaded.list(owner, "1", goal.id, stage.id, "writing")).map(row => [row.id, row.subjectId, row.stageId]),
    [[older.id, "writing", stage.id]]);
  assert.deepEqual(await reloaded.list({ ...owner, userId: "another-user" }, "1", goal.id, stage.id, "writing"), []);
});
test("clarification extracts only assumptions and never replaces confirmed facts",async()=>{
  const f=await setup(); const started=await f.service.command(owner,"message","messages",f.session.id,{base_version:f.session.version,message:"我想做一个网页，能投入120分钟"});
  await runner(f.repository,{message:"请确认想要的成果。",fields:{outcome:"一个网页",available_minutes:120}}).execute(owner,started.run!.id,"planning_clarify");
  const current=await f.service.get(owner,f.session.id);
  assert.equal(current.context.available_minutes?.value,30); assert.equal(current.context.outcome?.source,"assumption");
  assert.ok(current.context.outcome?.source_message_id); assert.equal((await f.repository.listPlans(owner)).length,0);
});
test("context patch uses CAS and rejects injected sources, fields and invalid dates",async()=>{
  const f=await setup();
  await assert.rejects(f.service.command(owner,"badver","context",f.session.id,{base_version:1,fields:{}}),{code:"LIGHTTICK_VERSION_CONFLICT"});
  for(const [key,value,source] of [["available_minutes",0,"user"],["period_end","2026-02-30","user"],["admin",true,"user"],["outcome","anything","imported"]])
    await assert.rejects(f.service.command(owner,String(key)+String(source),"context",f.session.id,{base_version:f.session.version,fields:{[key as string]:{value,source}}}),{code:"REQ_FIELD_INVALID"});
});
test("explicit deep planning gate and only one active run",async()=>{
  const f=await setup();
  await assert.rejects(f.service.command(owner,"no-gate","drafts",f.session.id,{base_version:f.session.version,context_revision:f.session.contextRevision}),{code:"LIGHTTICK_STATE_TRANSITION_INVALID"});
  const started=await draft(f); const current=await f.service.get(owner,f.session.id);
  await assert.rejects(f.service.command(owner,"second","drafts",f.session.id,{base_version:current.version,context_revision:current.contextRevision,deep_planning:true}),{code:"LIGHTTICK_PLANNING_BUSY"});
  assert.equal((await f.service.command(owner,"generate","drafts",f.session.id,{base_version:f.session.version,context_revision:f.session.contextRevision,deep_planning:true})).run!.id,started.run!.id);
});
test("draft adjustment supersedes the old draft and explicit confirmation is atomic and replayable",async()=>{
  const f=await setup(); let run=await draft(f); await runner(f.repository).execute(owner,run.run!.id,"week_plan");
  const old=await confirmInput(f); run=await draft(f,"adjust","换成五分钟的练习");
  await runner(f.repository,{tasks:[{title:"运行一个小示例",estimated_minutes:5}]}).execute(owner,run.run!.id,"week_plan");
  await assert.rejects(new LightTickPlanService(f.repository,clock).confirm(owner,old.draft_plan_id!,old.plan_version),{code:"LIGHTTICK_PLANNING_STALE"});
  const input=await confirmInput(f);
  const results=await Promise.all([f.service.command(owner,"confirm","confirm",f.session.id,input),f.service.command(owner,"confirm","confirm",f.session.id,input)]);
  assert.deepEqual(JSON.parse(JSON.stringify(results[0])),JSON.parse(JSON.stringify(results[1]))); assert.equal(results[0].session.status,"confirmed");
  assert.equal((await f.repository.listTasks(owner)).length,1); assert.equal((await f.repository.listTasks(owner))[0].estimatedMinutes,5);
});
test("context modification during provider execution discards stale output",async()=>{
  const f=await setup(); const started=await draft(f); let release!:()=>void; let entered!:()=>void;
  const signal=new Promise<void>(r=>entered=r); const held=new Promise<void>(r=>release=r);
  const ai=new LightTickAiRunner(f.repository,{complete:async()=>{entered();await held;return {provider:"fake",providerModel:"fake",text:JSON.stringify({tasks:[{title:"old",estimated_minutes:10}]})};}} as any,clock);
  const running=ai.execute(owner,started.run!.id,"week_plan"); await signal;
  const current=await f.service.get(owner,f.session.id);
  await f.service.command(owner,"revise","context",current.id,{base_version:current.version,fields:{available_minutes:{value:5,source:"confirmed"}}});
  release(); assert.equal((await running).errorCode,"LIGHTTICK_PLANNING_STALE");
  assert.equal((await f.repository.listPlans(owner)).length,0); assert.equal((await f.service.get(owner,current.id)).activeRunId,undefined);
});
test("provider failure preserves input and exposes safe retry without a fake draft",async()=>{
  const f=await setup(); const started=await draft(f);
  assert.equal((await runner(f.repository,new Error("private provider failure")).execute(owner,started.run!.id,"week_plan")).status,"failed");
  const current=await f.service.get(owner,f.session.id); assert.equal(current.status,"ready");assert.equal(current.lastError,"LIGHTTICK_AI_UNAVAILABLE");
  assert.deepEqual(current.context,f.session.context); assert.equal((await f.repository.listPlans(owner)).length,0);
  const retry=await draft(f,"retry");await runner(f.repository).execute(owner,retry.run!.id,"week_plan");
  assert.equal((await f.service.get(owner,f.session.id)).status,"draft_ready");
});
test("planning deadline aborts provider I/O and discards a response that still arrives", async () => {
  const f = await setup();
  const started = await draft(f);
  let providerSignal: AbortSignal | undefined;
  const { promise, resolve } = Promise.withResolvers<LLMCompletionResult>();
  const ai = new LightTickAiRunner(f.repository, {
    complete: async request => {
      providerSignal = request.signal;
      return promise;
    },
  }, clock, async name => ({ ...LIGHTTICK_AI_SCENES[name], timeoutMs: 5 }));

  const result = await ai.execute(owner, started.run!.id, "week_plan");
  assert.equal(providerSignal?.aborted, true);
  assert.equal(result.status, "failed");
  assert.equal(result.errorCode, "LIGHTTICK_AI_UNAVAILABLE");

  resolve({ provider: "fixture", modelKey: "fixture", providerModel: "fixture",
    text: JSON.stringify({ tasks: [{ title: "Late draft", estimated_minutes: 5 }] }) });
  const latest = await f.service.get(owner, f.session.id);
  assert.equal(latest.activeRunId, undefined);
  assert.equal(latest.draftPlanId, undefined);
  assert.deepEqual(await f.repository.listPlans(owner), []);
});
test("a write failure rolls back confirmation, and the same operation can retry",async()=>{
  const f=await setup();const started=await draft(f);await runner(f.repository).execute(owner,started.run!.id,"week_plan");const input=await confirmInput(f);
  const save=f.repository.saveTask.bind(f.repository);f.repository.saveTask=async()=>{throw new Error("disk");};
  await assert.rejects(f.service.command(owner,"confirm","confirm",f.session.id,input),/disk/);
  assert.equal((await f.repository.getPlan(owner,input.draft_plan_id!))!.status,"proposed");assert.equal((await f.repository.listTasks(owner)).length,0);
  assert.equal((await f.service.get(owner,f.session.id)).status,"draft_ready");
  f.repository.saveTask=save;assert.equal((await f.service.command(owner,"confirm","confirm",f.session.id,input)).session.status,"confirmed");
});
test("active-plan or goal changes invalidate confirmation",async()=>{
  const f=await setup();const started=await draft(f);await runner(f.repository).execute(owner,started.run!.id,"week_plan");const input=await confirmInput(f);
  await new LightTickGoalService(f.repository,clock).update(owner,f.goal.id,f.goal.version,{title:"changed"});
  await assert.rejects(f.service.command(owner,"confirm","confirm",f.session.id,input),{code:"LIGHTTICK_VERSION_CONFLICT"});
});
test("deleting an owner removes sessions and in-flight results cannot resurrect them",async()=>{
  const f=await setup();const started=await draft(f);await f.repository.deleteOwnerData(owner);
  await assert.rejects(f.service.get(owner,f.session.id),{code:"LIGHTTICK_RESOURCE_NOT_FOUND"});
  await assert.rejects(runner(f.repository).execute(owner,started.run!.id,"week_plan"),{code:"LIGHTTICK_RESOURCE_NOT_FOUND"});
});
test("additive session migration preserves legacy goals and persists across repository recreation",async()=>{
  const f=await setup();
  const before=await f.repository.getGoal(owner,f.goal.id);
  await runPostgresMigrations({connectionString,log:()=>undefined});
  const fresh=new PostgresLightTickRepository(pool);
  assert.deepEqual(await fresh.getGoal(owner,f.goal.id),before);
  assert.equal((await fresh.getPlanningSession(owner,f.session.id))!.contextRevision,2);
  const installed=await pool.query("SELECT name FROM zook_schema_migrations WHERE name='060_lighttick_planning_sessions.sql'");
  assert.equal(installed.rowCount,1);
});
