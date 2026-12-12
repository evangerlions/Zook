import test from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { createApplication } from "../support/create-test-application.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { ResearchService } from "../../src/modules/lighttick/investments/research/research.service.ts";
import { researchFields } from "../../src/modules/lighttick/investments/research/research.types.ts";
import { dailyIndicators } from "../../src/modules/lighttick/investments/market/market.indicators.ts";
import type { EvidenceReview } from "../../src/modules/lighttick/investments/research-ai/research-ai.types.ts";
import * as schemas from "../../src/generated/openapi/public-contracts.generated.ts";
test("research HTTP freezes selected personal model, uses real attached worker, produces secret-free AJV artifact and enforces membership", async () => {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  for (const userId of ["user_alice", "user_bob"])
    seed.appUsers.push({
      id: "research-ai-" + userId,
      appId: "lighttick",
      userId,
      status: "ACTIVE",
      accountRegion: "UNKNOWN",
      joinedAt: new Date().toISOString(),
    });
  const app = await createApplication({ seed, lighttickEnabled: true }),
    runtime = app.services.lighttickRuntime!,
    o = { appId: "lighttick" as const, userId: "user_alice" },
    r = new ResearchService(runtime.repository),
    id = "inv-http-ai-research";
  const symbol = (
    await r.createInstrument(
      o,
      { code: "600000", market: "SSE", kind: "stock", name: "Synthetic" },
      "symbol-original",
    )
  ).instrument;
  await r.write(
    o,
    id,
    {
      base_revision: 0,
      instrument_id: symbol.id,
      account_id: null,
      title: "Synthetic dossier",
      horizon: "short",
      market_sources: [],
      evidence: [],
      ...Object.fromEntries(researchFields.map((k) => [k, ""])),
    },
    "research-original",
  );
  await runtime.personalModel!.configure(
    o,
    {
      base_revision: 0,
      mode: "personal",
      base_url: "https://model.example/v1",
      model_name: "selected-research-model",
      api_key: "SYNTHETIC_PRIVATE_KEY",
    },
    "model-original",
  );
  let calls = 0;
  let evidenceReply: (EvidenceReview & { limitations: string }) | undefined;
  (runtime.personalModelDispatcher as any).transport = async (
    _url: any,
    init: any,
  ) => {
    calls++;
    const b = JSON.parse(init.body);
    assert.equal(b.model, "selected-research-model");
    assert.ok(!JSON.stringify(b).includes("SYNTHETIC_PRIVATE_KEY"));
    if (evidenceReply) {
      const context = JSON.parse(b.messages.find((message: { role: string }) => message.role === "user").content);
      assert.deepEqual(Object.keys(context).sort(), ["cutoff", "instrument", "sources"]);
      assert.deepEqual(context.sources.map((source: { id: string }) => source.id), ["evidence:0", "market:inv-http-evidence-market:1"]);
      assert.deepEqual(context.sources[1].last_close, { date: "2026-01-10", price: "12" });
      assert.ok(!JSON.stringify(context).includes("PERSONAL_FAMILY_FINANCIAL_NOTE"));
      assert.ok(!JSON.stringify(context).includes("https://source.example"));
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify(evidenceReply ?? {
                text: "Analysis",
                limitations: "Missing quotes",
                citations: ["research:" + id + ":1"],
              }),
            },
            finish_reason: "stop",
          },
        ],
      }),
    );
  };
  const call = (
    suffix: string,
    method = "GET",
    body?: unknown,
    key = "http-original",
    user = "user_alice",
  ) =>
    app.app.handle({
      method,
      path: "/api/v1/lighttick/investments/research-ai" + suffix,
      body,
      headers: {
        authorization:
          "Bearer " +
          app.services.tokenService.issueAccessToken(user, "lighttick"),
        "x-app-id": "lighttick",
        "idempotency-key": key,
      },
    });
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  const validate = ajv.compile(
    schemas.LightTickInvestmentResearchAIWorkEnvelopeSchema,
  );
  const b = {
    research_id: id,
    base_revision: 1,
    kind: "analysis",
    consent: true,
    model_mode: "personal",
    model_revision: 1,
  };
  const created = await call("", "POST", b);
  assert.equal(created.statusCode, 200, JSON.stringify(created.body));
  const work = (created.body as any).data;
  await runtime.worker!.researchAI!.execute(o, work.id);
  const response = await call("/" + work.id);
  assert.ok(validate(response.body), JSON.stringify(validate.errors));
  const done = (response.body as any).data;
  assert.equal(done.status, "succeeded");
  assert.equal(calls, 1);
  assert.equal(done.output.model, "selected-research-model");
  assert.ok(!JSON.stringify(done).includes("SYNTHETIC_PRIVATE_KEY"));
  assert.equal(done.adopted_at, null);
  await call("", "POST", b);
  assert.equal(calls, 1);
  assert.equal(
    (await call("/" + work.id, "GET", undefined, "unused-original", "user_bob"))
      .statusCode,
    404,
  );
  const adopted = await call(
    "/" + work.id + "/adopt",
    "POST",
    { base_revision: done.revision },
    "adopt-original",
  );
  assert.equal(adopted.statusCode, 200);
  assert.ok((adopted.body as any).data.adopted_at);
  const anon = await app.app.handle({
    method: "GET",
    path: "/api/v1/lighttick/investments/research-ai/" + work.id,
    headers: { "x-app-id": "lighttick" },
  });
  assert.equal(anon.statusCode, 401);

  const snapshotId = "inv-http-evidence-market";
  const availableAt = "2026-01-10T08:00:00Z";
  const bars = [{ date: "2026-01-10", open: "12", close: "12", high: "12", low: "12",
    volume_shares: "1000", amount_cny: "12000", turnover_rate_pct: null }];
  const inputDigest = "a".repeat(64);
  await runtime.repository.investments.market.publish(o, {
    id: snapshotId, revision: 1, instrument_id: symbol.id, instrument_revision: symbol.revision,
    work_id: "inv-research-evidence-fixture", created_at: availableAt, indicators: dailyIndicators(bars),
    dataset: {
      instrument_id: symbol.id, market: symbol.market, kind: symbol.kind, code: symbol.code,
      start: bars[0].date, end: bars[0].date, supplier: "csv", adapter_version: "test", price_basis: "unadjusted",
      realtime: false, retrieved_at: availableAt, available_at: availableAt, source_units: { volume: "shares", amount: "CNY" },
      bars, input_digest: inputDigest, calendar: { status: "available" }, missing_sessions: [], limitations: [],
    },
  });
  const evidenceId = "inv-http-stock-evidence";
  await r.write(o, evidenceId, {
    base_revision: 0, instrument_id: symbol.id, account_id: null, title: "Synthetic evidence dossier", horizon: "swing",
    ...Object.fromEntries(researchFields.map((field) => [field, ""])), portfolio_impact: "PERSONAL_FAMILY_FINANCIAL_NOTE",
    market_sources: [{ id: snapshotId, version: 1, input_digest: inputDigest }],
    evidence: [{ title: "Synthetic filing", content: "Revenue increased while cash flow declined.", locator: "Page 5",
      source_url: "https://source.example/filing", available_at: availableAt, contrary_evidence: "Operating expenses rose." }],
  }, "research-evidence-dossier");
  const evidenceRequest = { ...b, research_id: evidenceId, kind: "evidence_review" };
  assert.equal((await call("", "POST", { ...b, kind: "evidence_review" }, "empty-evidence-request")).statusCode, 422);
  assert.equal((await call("", "POST", { ...evidenceRequest, consent: false }, "no-evidence-consent")).statusCode, 422);
  evidenceReply = {
    supporting: [{ claim: "披露显示收入增长。", source_ids: ["evidence:0"] }],
    contrary: [{ claim: "净现金流承压。", source_ids: ["evidence:0"] }],
    missing: ["补查现金流下降原因。"], review_triggers: ["下一期经营现金流恢复时复查"], limitations: "样本只覆盖一期。",
  };
  const submitEvidence = (key: string) => call("", "POST", evidenceRequest, key);
  const evidenceCreated = await submitEvidence("create-evidence-review");
  assert.equal(evidenceCreated.statusCode, 200, JSON.stringify(evidenceCreated.body));
  const evidenceWork = (evidenceCreated.body as any).data;
  assert.deepEqual(evidenceWork.input.markets, []);
  assert.equal(evidenceWork.input.market_evidence[0].last_close.price, "12");
  await runtime.worker!.researchAI!.execute(o, evidenceWork.id);
  const evidenceResult = await call("/" + evidenceWork.id);
  assert.ok(validate(evidenceResult.body), JSON.stringify(validate.errors));
  const reviewed = (evidenceResult.body as any).data;
  assert.equal(reviewed.status, "succeeded");
  assert.equal(reviewed.output.prompt_version, "stock-evidence-v1");
  assert.deepEqual(reviewed.output.evidence_review.supporting, evidenceReply.supporting);
  assert.deepEqual(reviewed.output.citations, ["evidence:0"]);
  assert.equal((await call("/" + evidenceWork.id, "GET", undefined, "unused-original", "user_bob")).statusCode, 404);
  assert.equal((await call("/" + evidenceWork.id + "/adopt", "POST", { base_revision: reviewed.revision }, "adopt-evidence")).statusCode, 200);
  evidenceReply = { ...evidenceReply, supporting: [{ claim: "无依据断言", source_ids: ["evidence:99"] }] };
  const unsupported = (await submitEvidence("unsupported-evidence-review")).body as any;
  await runtime.worker!.researchAI!.execute(o, unsupported.data.id);
  const failed = (await call("/" + unsupported.data.id)).body as any;
  assert.equal(failed.data.status, "failed");
  assert.equal(failed.data.output, null);

  await runtime.personalModel!.configure(
    o,
    {
      base_revision: 1,
      mode: "platform",
      base_url: null,
      model_name: null,
      api_key: null,
    },
    "clear-model-original",
  );
  assert.equal(
    (await call("", "POST", b, "stale-model-request")).statusCode,
    409,
  );
  assert.equal(calls, 3);
});
