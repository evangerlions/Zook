import assert from "node:assert/strict";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { shanghaiDate } from "../../src/modules/lighttick/household-finance/household-finance.validation.ts";
import { LIGHTTICK_AI_ROUTING_CONFIG_KEY } from "../../src/services/app-ai-routing-config.service.ts";

test("household investment HTTP flow uses adopted holdings, limits model inputs, saves a journal decision and keeps actual assets", async t => {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  for (const userId of ["user_alice", "user_bob"])
    seed.appUsers.push({ id: "household-investment-" + userId, appId: "lighttick", userId, status: "ACTIVE",
      accountRegion: "UNKNOWN", joinedAt: new Date().toISOString() });
  const app = await createApplication({ seed, lighttickEnabled: true });
  const runtime = app.services.lighttickRuntime!;
  const owner = { appId: "lighttick", userId: "user_alice" } as const;
  const today = shanghaiDate(runtime.today.now());
  const valueOn = "2026-10-26";
  const broker = "inv-household-broker-1234";
  const root = "household-finance";
  const call = (path: string, method = "GET", body?: unknown, key = "household-test-unused", user = owner.userId as string) =>
    app.app.handle({ path: "/api/v1/lighttick/" + path, method, body, headers: {
      authorization: "Bearer " + app.services.tokenService.issueAccessToken(user, "lighttick"),
      "x-app-id": "lighttick", "idempotency-key": key,
    } });
  const ok = async (request: ReturnType<typeof call>) => {
    const reply = await request;
    assert.equal(reply.statusCode, 200, JSON.stringify(reply.body));
    return reply.body.data;
  };
  const funds = [];
  for (const code of ["012345", "012346"]) {
    const item = await ok(call("investments/instruments", "POST", { market: "FUND", kind: "fund", code, name: "合成基金 " + code }, "household-fund-" + code));
    funds.push(item.instrument.id as string);
  }
  const portfolio = "investments/accounts/" + broker;
  await ok(call(portfolio, "PUT", { base_revision: 0, name: "合成证券账户", currency: "CNY", baseline_date: "2026-01-01",
    opening_cash: "2000", opening_positions: funds.map(instrument_id => ({ instrument_id, quantity: "10000", cost: "10000" })) }, "household-broker-open"));
  for (const [i, instrument_id] of funds.entries())
    await ok(call(portfolio + "/portfolio/facts/inv-household-nav-" + i, "PUT", {
      base_revision: 0, base_account_revision: i + 1, kind: "fund_nav", instrument_id, date: valueOn, nav: i ? "7" : "3", source_label: "合成净值",
    }, "household-broker-nav-" + i));
  const work = await ok(call(portfolio + "/portfolio/work", "POST", { kind: "valuation", base_revision: 3, date: valueOn, sources: {} }, "household-broker-preview"));
  await runtime.worker!.portfolio!.execute(owner, work.id);
  const valued = await ok(call(portfolio + "/portfolio/work/" + work.id));
  await ok(call(portfolio + "/portfolio/work/" + work.id + "/adopt", "POST", { base_revision: 3, preview_digest: valued.output.preview_digest }, "household-broker-adopt"));

  let revision = 0;
  const command = async (kind: string, data: object) => {
    const result = await ok(call(root + "/commands", "POST", { base_revision: revision, kind, data }, "household-command-" + revision));
    revision = result.revision;
    return result.id as string;
  };
  const cash = await command("account", { name: "手工投资账户的可提取余额", kind: "investment" });
  await command("balance", { account_id: cash, date: today, balance: "50000", available: "50000" });
  const account_id = await command("account", { name: "家庭基金", kind: "investment", investment_account_id: broker });
  await command("obligation", { name: "近期应付", amount: "20000", due_date: today, direction: "outgoing", status: "planned" });
  const scenario = { account_id, instrument_id: funds[0], action: "add", amount: "15000", fee: "20", funding: "household",
    cash_floor: "20000", weight_ceiling: "35", shock_percent: "20", check_on: today };
  const before = await ok(call(root + "/investment-preview", "POST", scenario));
  assert.equal(before.cash_gap, "5000");
  assert.equal(before.after.weight, "39.119847");
  assert.equal(before.source.valuation_date, valueOn);
  assert.equal((await call(root + "/investment-preview", "POST", scenario, "unused", "user_bob")).statusCode, 404);

  const analysis = { kind: "investment", scenario, preview_id: before.preview_id, consent: true };
  let answer: "rank" | "fabricate" | "mutate" = "rank";
  const llm = t.mock.method(app.services.llmManager, "complete", async request => {
    const expected = ["valuation_dated", "cash_floor_shortfall", "concentration_limit"];
    assert.deepEqual(request.usageOwner, owner);
    assert.equal(request.maxTokens, 160);
    assert.deepEqual(request.messages.map((message: { role: string }) => message.role), ["system", "user"]);
    const input = JSON.parse(request.messages[1].content);
    assert.deepEqual(Object.keys(input).sort(), ["codes", "kind"]);
    assert.equal(input.kind, "investment");
    assert.deepEqual(new Set(input.codes), new Set(expected));
    if (answer === "mutate") await command("balance", { account_id: cash, date: today, balance: "51000", available: "51000" });
    return { text: JSON.stringify({ ordered_codes: answer === "fabricate" ? ["unverified_future_return"] : expected.reverse() }), finishReason: "stop" };
  });
  assert.equal((await call(root + "/analysis", "POST", { ...analysis, consent: false })).statusCode, 422);
  assert.equal((await ok(call(root + "/analysis", "POST", analysis))).mode, "rules");
  assert.equal(llm.mock.callCount(), 0);
  const raw = await app.services.appConfigService.getValue("lighttick", LIGHTTICK_AI_ROUTING_CONFIG_KEY);
  const routing = JSON.parse(raw!);
  const scene = routing.scenes.household_finance_review;
  scene.costUsdPerMillionInputTokens = 100_000;
  scene.costUsdPerMillionOutputTokens = 100_000;
  await app.services.appAiRoutingConfigService.updateConfig("lighttick", JSON.stringify(routing));
  assert.equal((await ok(call(root + "/analysis", "POST", analysis))).mode, "rules");
  assert.equal(llm.mock.callCount(), 0);
  scene.costUsdPerMillionInputTokens = 1;
  scene.costUsdPerMillionOutputTokens = 2;
  await app.services.appAiRoutingConfigService.updateConfig("lighttick", JSON.stringify(routing));
  const reviewed = await ok(call(root + "/analysis", "POST", analysis));
  assert.equal(reviewed.mode, "ai");
  assert.equal(reviewed.points[0].code, "concentration_limit");
  answer = "fabricate";
  const fallback = await ok(call(root + "/analysis", "POST", analysis));
  assert.equal(fallback.mode, "rules");
  assert.equal(fallback.points.some((point: { code: string }) => point.code === "unverified_future_return"), false);

  const write = { preview_id: before.preview_id, scenario, reason: "仍需复查家庭现金约束" };
  answer = "mutate";
  assert.equal((await call(root + "/analysis", "POST", analysis)).statusCode, 409);
  assert.equal((await call(root + "/analysis", "POST", analysis)).statusCode, 409);
  assert.equal(llm.mock.callCount(), 3);
  assert.equal((await call(root + "/investment-decisions", "POST", write, "household-decision-stale")).statusCode, 409);
  const current = await ok(call(root + "/investment-preview", "POST", scenario));
  const confirmed = { ...write, preview_id: current.preview_id };
  const saved = await ok(call(root + "/investment-decisions", "POST", confirmed, "household-decision-save"));
  assert.deepEqual(await ok(call(root + "/investment-decisions", "POST", confirmed, "household-decision-save")), saved);
  const journal = await ok(call("investments/journal/decisions/" + saved.decision_id));
  assert.equal(journal.decision.action, "add");
  assert.equal(journal.decision.account_id, broker);
  assert.deepEqual(journal.fills, []);
  const after = await ok(call(root));
  assert.equal(after.accounts.find((row: { id: string }) => row.id === account_id).balance, "102000");
  const exported = await ok(call(root + "/export"));
  assert.equal(exported.workspace.decisions[0].comparison.preview_id, current.preview_id);
  const original = await ok(call(portfolio));
  await ok(call(portfolio + "/status", "POST", { base_revision: original.revision, archived: true }, "household-broker-archive"));
  assert.equal((await call(root + "/investment-preview", "POST", scenario)).statusCode, 404);
});
