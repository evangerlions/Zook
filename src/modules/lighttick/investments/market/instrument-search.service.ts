import { fail } from "../../learning/native-learning.validation.ts";
import { marketJson } from "./lossless-json.ts";
import { MarketTransport } from "./market.transport.ts";
import { MarketDataError } from "./market.validation.ts";

/** 东方财富公开的网页搜索接口；只用来把「名字」换成「代码 + 市场 + 品种」。 */
const SEARCH_URL = "https://searchapi.eastmoney.com/api/suggest/get";
const SEARCH_TOKEN = "D43BF722C8E33BDC906FB84D85E326E8";
const SSE_STOCK = ["600", "601", "603", "605", "688"];
const SZSE_STOCK = ["000", "001", "002", "003", "300", "301"];

export interface InstrumentCandidate {
  name: string;
  code: string;
  market: "SSE" | "SZSE";
  kind: "stock" | "etf";
}

/** 只保留登记标的和日线任务能接受的沪深股票、ETF；港股、美股、指数和北交所一律剔除。 */
export function instrumentCandidates(packet: any): InstrumentCandidate[] {
  const table = packet?.QuotationCodeTable;
  if (String(table?.Status) !== "0" || !Array.isArray(table?.Data)) return [];
  const seen = new Set<string>(),
    items: InstrumentCandidate[] = [];
  for (const row of table.Data) {
    if (!row || typeof row !== "object" || items.length >= 10) continue;
    const code = typeof row.Code === "string" ? row.Code : "",
      name = typeof row.Name === "string" ? row.Name.trim() : "",
      market =
        row.MktNum === "1" ? "SSE" : row.MktNum === "0" ? "SZSE" : null;
    if (!/^\d{6}$/.test(code) || !name || name.length > 60 || !market) continue;
    let kind: InstrumentCandidate["kind"] | null = null;
    if (row.Classify === "AStock") {
      const ok =
        market === "SSE"
          ? SSE_STOCK.includes(code.slice(0, 3))
          : SZSE_STOCK.includes(code.slice(0, 3));
      if (ok) kind = "stock";
    } else if (row.Classify === "Fund") {
      const ok =
        market === "SSE" ? /^5\d{5}$/.test(code) : /^15\d{4}$/.test(code);
      if (ok) kind = "etf";
    }
    if (!kind) continue;
    const id = market + ":" + code;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({ name, code, market, kind });
  }
  return items;
}

export class InstrumentSearchService {
  constructor(readonly transport = new MarketTransport()) {}
  async search(keyword: string) {
    const q = keyword.trim();
    if (!q || q.length > 30 || /[\u0000-\u001f]/.test(q))
      fail(422, "请输入 1 到 30 个字的名字或代码。");
    const url = new URL(SEARCH_URL);
    url.search = new URLSearchParams({
      input: q,
      type: "14",
      token: SEARCH_TOKEN,
      count: "20",
    }).toString();
    try {
      const raw = await this.transport.text(
        url.toString(),
        { method: "GET", headers: { "User-Agent": "Mozilla/5.0" } },
        new AbortController().signal,
      );
      return { items: instrumentCandidates(marketJson(raw)) };
    } catch (error) {
      if (error instanceof MarketDataError)
        fail(503, "暂时搜不到，请稍后再试，或者直接填写证券代码。");
      throw error;
    }
  }
}