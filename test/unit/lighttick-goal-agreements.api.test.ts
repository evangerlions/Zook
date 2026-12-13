import assert from "node:assert/strict";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  LightTickAgreementListEnvelopeSchema,
  LightTickAgreementResultEnvelopeSchema,
} from "../../src/generated/openapi/public-contracts.generated.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import type { HttpRequest } from "../../src/shared/types.ts";
import { createApplication } from "../support/create-test-application.ts";

const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as any)(ajv);
const validateList = ajv.compile(LightTickAgreementListEnvelopeSchema);
const validateResult = ajv.compile(LightTickAgreementResultEnvelopeSchema);

const appId = "lighttick";
const owner = { appId, userId: "user_alice" };
const now = new Date("2026-12-01T00:00:00Z");
const week1 = { start: "2026-12-01", end: "2026-12-07" };

async function fixture() {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  seed.appUsers.push({ id: "agreement-api-alice", appId, userId: owner.userId, status: "ACTIVE", accountRegion: "UNKNOWN", joinedAt: now.toISOString() });
  const { app, services: { lighttickRuntime: runtime, tokenService } } = await createApplication({ seed, lighttickEnabled: true });
  const goal = await new LightTickGoalService(runtime.repository, () => now).create(owner, { title: "Learn", constraints: {} });
  let sequence = 0;
  async function call(path: string, method: HttpRequest["method"] = "GET", body?: HttpRequest["body"],
    { key, query = {} }: { key?: string; query?: HttpRequest["query"] } = {}) {
    const response = await app.handle({ path: "/api/v1/lighttick/" + path, method, query, body, headers: {
      authorization: "Bearer " + tokenService.issueAccessToken(owner.userId, appId),
      "x-app-id": appId, "idempotency-key": key ?? "agreement-api-" + (++sequence),
    } });
    return { ...response, ...response.body as { data: any; code: string } };
  }
  return { call, goal };
}

function createBody(goalVersion: number, overrides: Record<string, unknown> = {}) {
  return {
    id: "agreement-api", base_version: goalVersion, source_kind: "next_week_advice", source_ref_id: "lighttick_run_advice",
    source_ref_version: null, statement: "Keep one feedback session a week.", scope: "temporary",
    starts_on: week1.start, ends_on: week1.end, carry_forward: true, reason: "Confirmed in review.", ...overrides,
  };
}

test("agreement routes speak the contract: create, replay, correct, retract and window status", async () => {
  const { call, goal } = await fixture();
  const created = await call(`goals/${goal.id}/agreements`, "POST", createBody(1), { key: "agreement-create" });
  assert.equal(created.statusCode, 200);
  assert.equal(validateResult(created.data), true, JSON.stringify(validateResult.errors));
  assert.equal(created.data.agreement.revision, 1);
  assert.equal(created.data.agreement.active, true);

  const replay = await call(`goals/${goal.id}/agreements`, "POST", createBody(1), { key: "agreement-create" });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.data.agreement.revision, 1);

  const missing = await call(`goals/${goal.id}/agreements`, "POST", { ...createBody(2), statement: undefined });
  assert.equal(missing.statusCode, 422);

  const unauthorizedAi = await call(`goals/${goal.id}/agreements`, "POST",
    createBody(2, { id: "agreement-ai", ai_interpretation: "AI thinks this is perfectionism." }));
  assert.equal(unauthorizedAi.statusCode, 422);

  const corrected = await call(`goals/${goal.id}/agreements/agreement-api/correction`, "POST", {
    base_version: 2, base_revision: 1, statement: "Keep one feedback session before Friday.", scope: "temporary",
    starts_on: week1.start, ends_on: week1.end, carry_forward: true, reason: "Wording fix.",
  }, { key: "agreement-correct" });
  assert.equal(corrected.statusCode, 200);
  assert.equal(corrected.data.agreement.revision, 2);
  assert.equal(corrected.data.agreement.corrects_revision, 1);

  const staleRef = await call(`goals/${goal.id}/agreements/agreement-api/retraction`, "POST",
    { base_version: 3, base_revision: 1, reason: "Stale revision." });
  assert.equal(staleRef.statusCode, 409);

  const listWindow = await call(`goals/${goal.id}/agreements`, "GET", undefined,
    { query: { period_start: week1.start, period_end: week1.end } });
  assert.equal(listWindow.statusCode, 200);
  assert.equal(validateList(listWindow.data), true, JSON.stringify(validateList.errors));
  assert.equal(listWindow.data.agreements.length, 1);
  assert.equal(listWindow.data.agreements[0].current_revision, 2);
  assert.equal(listWindow.data.agreements[0].revisions.length, 2);
  assert.equal(listWindow.data.agreements[0].window_status, "carried");

  const retracted = await call(`goals/${goal.id}/agreements/agreement-api/retraction`, "POST",
    { base_version: 3, base_revision: 2, reason: "Needs rethinking." }, { key: "agreement-retract" });
  assert.equal(retracted.statusCode, 200);
  assert.equal(retracted.data.agreement.active, false);
  assert.equal(retracted.data.agreement.statement, "Keep one feedback session before Friday.");

  const after = await call(`goals/${goal.id}/agreements`, "GET", undefined,
    { query: { period_start: week1.start, period_end: week1.end } });
  assert.equal(after.data.agreements[0].revisions.length, 3);
  assert.equal(after.data.agreements[0].window_status, "retracted");
});
