import test from "node:test";
import assert from "node:assert/strict";
import {
  instrumentCandidates,
  InstrumentSearchService,
} from "../../src/modules/lighttick/investments/market/instrument-search.service.ts";
import { MarketTransport } from "../../src/modules/lighttick/investments/market/market.transport.ts";

const packet = (rows: any[], status = 0) => ({
  QuotationCodeTable: { Status: status, Data: rows },
});
const row = (over: Record<string, unknown> = {}) => ({
  Code: "600519",
  Name: "贵州茅台",
  Classify: "AStock",
  MktNum: "1",
  ...over,
});
const fake = (perform: (url: string) => Response | Promise<Response>) =>
  new MarketTransport((async (u: any) => perform(String(u))) as typeof fetch);

test("search keeps only SSE/SZSE stocks and ETFs that instrument registration accepts", () => {
  const items = instrumentCandidates(
    packet([
      row(),
      row({ Code: "300750", Name: "宁德时代", MktNum: "0" }),
      row({ Code: "510300", Name: "沪深300ETF华泰柏瑞", Classify: "Fund" }),
      row({ Code: "159330", Name: "沪深300ETF东财", Classify: "Fund", MktNum: "0" }),
      row({ Code: "82846", Name: "安硕沪深三百-R", Classify: "HK", MktNum: "116" }),
      row({ Code: "03750", Name: "宁德时代", Classify: "HK", MktNum: "116" }),
      row({ Code: "830799", Name: "北交所样本", MktNum: "0" }),
      row({ Code: "000300", Name: "沪深300", Classify: "Index", MktNum: "1" }),
      row({ Code: "600519", Name: "贵州茅台重复" }),
    ]),
  );
  assert.deepEqual(
    items.map((i) => i.code),
    ["600519", "300750", "510300", "159330"],
  );
  assert.deepEqual(items[3], {
    name: "沪深300ETF东财",
    code: "159330",
    market: "SZSE",
    kind: "etf",
  });
});

test("a failed or malformed upstream packet yields no candidates", () => {
  assert.deepEqual(instrumentCandidates(packet([row()], 1)), []);
  assert.deepEqual(instrumentCandidates({}), []);
});

test("search calls the eastmoney suggest endpoint with the keyword and maps rows", async () => {
  const seen: string[] = [];
  const transport = new MarketTransport((async (u: any) => {
    seen.push(String(u));
    return new Response(JSON.stringify(packet([row()])), { status: 200 });
  }) as typeof fetch);
  const result = await new InstrumentSearchService(transport).search(" 茅台 ");
  const url = new URL(seen[0]);
  assert.equal(url.hostname, "searchapi.eastmoney.com");
  assert.equal(url.pathname, "/api/suggest/get");
  assert.equal(url.searchParams.get("input"), "茅台");
  assert.equal(url.searchParams.get("type"), "14");
  assert.equal(url.searchParams.get("count"), "20");
  assert.deepEqual(result, {
    items: [{ name: "贵州茅台", code: "600519", market: "SSE", kind: "stock" }],
  });
});

test("search rejects empty or overlong keywords before calling upstream", async () => {
  let called = 0;
  const transport = fake(() => {
    called++;
    return new Response("{}", { status: 200 });
  });
  const service = new InstrumentSearchService(transport);
  await assert.rejects(() => service.search("   "), (e: any) => e.statusCode === 422);
  await assert.rejects(() => service.search("a".repeat(31)), (e: any) => e.statusCode === 422);
  assert.equal(called, 0);
});

test("search reports upstream failures as 503 with a plain message", async () => {
  const transport = fake(() => new Response("oops", { status: 500 }));
  await assert.rejects(
    () => new InstrumentSearchService(transport).search("贵州茅台"),
    (e: any) => e.statusCode === 503 && /搜不到/.test(e.message),
  );
});