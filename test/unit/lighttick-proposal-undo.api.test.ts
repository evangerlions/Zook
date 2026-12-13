import assert from "node:assert/strict";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  LightTickChangeProposalDataSchema,
  LightTickEnvelopeSchema,
} from "../../src/generated/openapi/public-contracts.generated.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import { LightTickPlanService } from "../../src/modules/lighttick/lighttick-plan.service.ts";
import { LightTickProposalService } from "../../src/modules/lighttick/lighttick-proposal.service.ts";
import type { HttpRequest } from "../../src/shared/types.ts";
import { createApplication } from "../support/create-test-application.ts";

const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as any)(ajv);
const validateEnvelope = ajv.compile(LightTickEnvelopeSchema);
const validateProposal = ajv.compile(LightTickChangeProposalDataSchema);

const appId = "lighttick";
const owner = { appId, userId: "user_alice" };
// 真实时钟：撤销 24 小时窗口由 runtime 服务用系统时钟判断，夹具日期必须贴近真实时间。
const now = new Date();
const day = (offset: number) => new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
const iso = (offsetMs: number) => new Date(now.getTime() + offsetMs).toISOString();

async function fixture() {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ id: "proposal-undo-alice", appId, userId: owner.userId, status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: iso(0) });
  const { app, services: { lighttickRuntime: runtime, tokenService } } = await createApplication({ seed, lighttickEnabled: true });
  const goal = await new LightTickGoalService(runtime.repository, () => now).create(owner, { title: "Learn", constraints: {} });
  const plans = new LightTickPlanService(runtime.repository, () => now);
  const proposed = await plans.createProposed(owner, { goalId: goal.id, granularity: "week",
    periodStart: day(0), periodEnd: day(6), source: "template",
    tasks: [{ title: "Write outline", estimatedMinutes: 30 }] });
  const active = await plans.confirm(owner, proposed.id, 1);
  const task = active.tasks[0]!;
  const service = new LightTickProposalService(runtime.repository, () => now);
  const proposal = await runtime.repository.saveProposal({ ...owner, id: "proposal-undo-api", planId: active.plan.id,
    basePlanVersion: active.plan.version, status: "pending", reason: "Push the first step",
    diff: [{ action: "defer_task", task_id: task.id, scheduled_for: iso(4 * 86_400_000) }],
    impact: { task_count_delta: 0, total_minutes_delta: 0, commitment_boundary_changed: true },
    expiresAt: iso(7 * 86_400_000), version: 1, createdAt: iso(0), updatedAt: iso(0) });
  const accepted = await service.accept(owner, proposal.id, 1);

  let sequence = 0;
  async function call(path: string, method: HttpRequest["method"] = "GET", body?: HttpRequest["body"],
    key = "proposal-undo-api-" + (++sequence)) {
    const response = await app.handle({ path: "/api/v1/lighttick/" + path, method, body, headers: {
      authorization: "Bearer " + tokenService.issueAccessToken(owner.userId, appId),
      "x-app-id": appId, "idempotency-key": key,
    } });
    return { ...response, ...response.body as { data: any; code: string; message: string } };
  }
  return { call, task, accepted, repository: runtime.repository };
}

test("undo route speaks the contract: 200 with proposal data, idempotent replay, 404 and already-undone 409", async () => {
  const { call, task, accepted, repository } = await fixture();

  const missing = await call("change-proposals/not-there/undo", "POST", { base_version: 1 });
  assert.equal(missing.statusCode, 404);

  const done = await call(`change-proposals/${accepted.proposal.id}/undo`, "POST", { base_version: accepted.proposal.version }, "undo-key-1");
  assert.equal(done.statusCode, 200);
  assert.ok(validateEnvelope(done as any), JSON.stringify(validateEnvelope.errors));
  assert.ok(validateProposal(done.data), JSON.stringify(validateProposal.errors));
  assert.equal(done.data.status, "undone");

  // 同幂等键重放返回原结果，不会二次撤销。
  const replay = await call(`change-proposals/${accepted.proposal.id}/undo`, "POST",
    { base_version: accepted.proposal.version }, "undo-key-1");
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.data.status, "undone");

  // 新请求重复撤销：状态已是 undone，409 讲清原因。
  const again = await call(`change-proposals/${accepted.proposal.id}/undo`, "POST", { base_version: done.data.version }, "undo-key-2");
  assert.equal(again.statusCode, 409);
  assert.match(String(again.message), /已经撤销过/);

  // 任务恢复到接受前排期。
  const restored = (await repository.listTasks(owner)).find(row => row.id === task.id)!;
  assert.equal(restored.scheduledFor, task.scheduledFor);
});
