import test from "node:test";
import assert from "node:assert/strict";
import Ajv from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { createApplication } from "../support/create-test-application.ts";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import * as schemas from "../../src/generated/openapi/public-contracts.generated.ts";

test("instrument search validates the keyword, requires auth and returns registered candidates", async () => {
  const seed = buildDefaultSeed(undefined, { includeLightTick: true });
  const userId = "user_alice";
  seed.appUsers.push({
    id: "investor-" + userId,
    appId: "lighttick",
    userId,
    status: "ACTIVE",
    accountRegion: "UNKNOWN",
    joinedAt: new Date().toISOString(),
  });
  const app = await createApplication({ seed, lighttickEnabled: true });
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  const call = (q: string, auth = true) =>
    app.app.handle({
      path: "/api/v1/lighttick/investments/instruments/search",
      method: "GET",
      query: { q },
      headers: {
        "x-app-id": "lighttick",
        ...(auth
          ? {
              authorization:
                "Bearer " +
                app.services.tokenService.issueAccessToken(userId, "lighttick"),
            }
          : {}),
      },
    });
  const anonymous = await call("茅台", false);
  assert.equal(anonymous.statusCode, 401);
  const empty = await call("  ");
  assert.equal(empty.statusCode, 422);
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          QuotationCodeTable: {
            Status: 0,
            Data: [
              {
                Code: "510300",
                Name: "沪深300ETF华泰柏瑞",
                Classify: "Fund",
                MktNum: "1",
              },
              {
                Code: "03750",
                Name: "宁德时代",
                Classify: "HK",
                MktNum: "116",
              },
            ],
          },
        }),
        { status: 200 },
      )) as typeof fetch;
    const ok = await call("沪深300");
    assert.equal(ok.statusCode, 200, JSON.stringify(ok.body));
    const validate = ajv.compile(
      (schemas as any)["LightTickInvestmentInstrumentSearchEnvelopeSchema"],
    );
    assert.equal(
      validate(JSON.parse(JSON.stringify(ok.body))),
      true,
      JSON.stringify(validate.errors),
    );
    assert.deepEqual(ok.body.data.items, [
      {
        name: "沪深300ETF华泰柏瑞",
        code: "510300",
        market: "SSE",
        kind: "etf",
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});