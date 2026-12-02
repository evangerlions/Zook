import type { LLMManager } from "../../../services/llm-manager.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { LIGHTTICK_SYSTEM_PROMPT, LIGHTTICK_SCENE_PROMPTS } from "../ai/lighttick-ai-prompts.ts";
import { LIGHTTICK_AI_SCENES } from "../ai/lighttick-ai-scenes.ts";
import { parseLightTickJson } from "../ai/lighttick-ai-validation.ts";
import type { LightTickOwner } from "../lighttick.types.ts";

/**
 * 阅读发现（AI 找文章）。
 *
 * 与「文章库搜索」是两件事：这里搜的是全网，不是已收录的文章。
 * 链路：网络搜索上游拿候选 → AI 只做筛选、中文摘要与归类。
 * 两条诚实边界：
 * 1. URL 与标题永远来自搜索结果，AI 只能按序号引用，不允许自造链接；
 * 2. AI 失败时降级为 search_only（原始搜索摘要），并在 basis 里写明，不假装筛选过。
 */

export interface ReadingSearchResult { title: string; url: string; snippet: string; excerpt: string; publishedAt: string | null }

export interface ReadingDiscoveryCandidate {
  title: string; url: string; source: string; summary: string; topic: string; reason: string;
  /** 搜索上游带回的正文节选（可能被截断）：收录时存入 body（body_kind=excerpt），不当作全文。 */
  excerpt: string;
  published_at: string | null;
}

export interface ReadingDiscoveryResult {
  query_used: string; basis: "ai_curated" | "search_only"; searched_at: string;
  candidates: ReadingDiscoveryCandidate[];
}

export interface ReadingDiscoveryConfig {
  enabled: boolean; baseUrl: string; secretRef: string; maxResults: number; upstreamTimeoutMs: number;
}

export const READING_DISCOVERY_CONFIG_KEY = "lighttick.reading_discovery";

export const defaultReadingDiscoveryConfig: ReadingDiscoveryConfig = {
  enabled: false, baseUrl: "https://api.deepseek.com",
  secretRef: "{{zook.ps.deepseek.web_search_api_key}}", maxResults: 8, upstreamTimeoutMs: 10_000,
};

const SECRET_REFERENCE = /^\{\{\s*zook\.ps\.([A-Za-z0-9._:-]+)\s*\}\}$/;

export function parseReadingDiscoveryConfig(input: unknown): ReadingDiscoveryConfig {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new ApplicationError(503, "READING_DISCOVERY_UNAVAILABLE", "Reading discovery config must be an object.");
  const c = input as Record<string, unknown>;
  if (typeof c.enabled !== "boolean" || typeof c.baseUrl !== "string" || typeof c.secretRef !== "string" || !SECRET_REFERENCE.test(c.secretRef.trim()))
    throw new ApplicationError(503, "READING_DISCOVERY_UNAVAILABLE", "Invalid reading discovery enablement, baseUrl or secret reference.");
  let base: URL;
  try { base = new URL(c.baseUrl); } catch { throw new ApplicationError(503, "READING_DISCOVERY_UNAVAILABLE", "Invalid reading discovery baseUrl."); }
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.pathname !== "/" && base.pathname !== "")
    throw new ApplicationError(503, "READING_DISCOVERY_UNAVAILABLE", "Reading discovery baseUrl must be a bare http(s) origin.");
  const maxResults = c.maxResults, timeout = c.upstreamTimeoutMs;
  if (!Number.isInteger(maxResults) || (maxResults as number) < 1 || (maxResults as number) > 10 ||
    !Number.isInteger(timeout) || (timeout as number) < 1000 || (timeout as number) > 30_000)
    throw new ApplicationError(503, "READING_DISCOVERY_UNAVAILABLE", "Invalid reading discovery limits.");
  return { enabled: c.enabled, baseUrl: c.baseUrl.replace(/\/+$/, ""), secretRef: c.secretRef.trim(), maxResults: maxResults as number, upstreamTimeoutMs: timeout as number };
}

const clip = (value: string, size: number) => [...value].slice(0, size).join("");

/** 搜索上游响应投影：只收 http(s) 链接、去重、截断，外部payload永远不直接透传。 */
export function projectReadingSearchResults(payload: unknown, limit: number): ReadingSearchResult[] {
  if (!payload || typeof payload !== "object" || !Array.isArray((payload as { results?: unknown }).results))
    throw new Error("Invalid search response.");
  const output: ReadingSearchResult[] = [];
  const seen = new Set<string>();
  for (const row of (payload as { results: unknown[] }).results) {
    if (!row || typeof row !== "object") continue;
    const item = row as Record<string, unknown>;
    if (typeof item.url !== "string" || typeof item.title !== "string" || typeof item.snippet !== "string") continue;
    let url: URL;
    try { url = new URL(item.url); } catch { continue; }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || item.url.length > 2048) continue;
    url.hash = "";
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    output.push({
      title: clip(item.title, 200), url: url.href,
      snippet: clip(typeof item.summary === "string" && item.summary ? item.summary : item.snippet, 800),
      // need_content=true 时上游会带正文；可能被截断或只是预览，所以只当节选用，不标全文字段。
      excerpt: clip(typeof item.content === "string" ? item.content : "", 4_000),
      publishedAt: typeof item.date === "string" && Number.isFinite(Date.parse(item.date)) ? item.date : null,
    });
    if (output.length === limit) break;
  }
  return output;
}

/** DeepSeek 兼容的 tools/search 上游。baseUrl 可配置，本地联调指向 mock。 */
export class ReadingSearchClient {
  constructor(private readonly baseUrl: string, private readonly fetchImpl: typeof fetch = fetch) {}

  async search(query: string, limit: number, key: string, signal: AbortSignal): Promise<ReadingSearchResult[]> {
    const response = await this.fetchImpl(`${this.baseUrl}/v1/tools/search`, {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      // 要正文：导读和收录都靠它，否则收进来的文章只能靠一句摘要写导读。
      body: JSON.stringify({ query, count: limit, need_content: true }),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Search upstream status ${response.status}`); }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Search upstream body missing.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 256_000) throw new Error("Search upstream body too large.");
        chunks.push(value);
      }
    } finally { await reader.cancel(); }
    return projectReadingSearchResults(JSON.parse(Buffer.concat(chunks).toString("utf8")), limit);
  }
}

export interface ReadingDiscoveryAccess { config: ReadingDiscoveryConfig; key: string }

/** 运营侧 routing 覆盖会把字面量拓宽成 string/number，这里只要求结构形状。 */
interface ResolvedScene { modelAlias: string; timeoutMs: number; maxContextTokens: number; maxOutputTokens: number }

export class ReadingDiscoveryService {
  constructor(
    private readonly llm: Pick<LLMManager, "complete">,
    private readonly resolveScene: () => Promise<ResolvedScene>,
    private readonly access: () => Promise<ReadingDiscoveryAccess | undefined>,
    private readonly clientFactory: (baseUrl: string) => ReadingSearchClient = (baseUrl) => new ReadingSearchClient(baseUrl),
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async discover(owner: LightTickOwner, input: { query?: unknown; topic?: unknown }): Promise<ReadingDiscoveryResult> {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (!query || [...query].length > 128)
      throw new ApplicationError(422, "REQ_FIELD_INVALID", "query must contain 1 to 128 Unicode characters.");
    const topic = typeof input.topic === "string" ? input.topic.trim() : "";
    if ([...topic].length > 40)
      throw new ApplicationError(422, "REQ_FIELD_INVALID", "topic must contain at most 40 Unicode characters.");

    const access = await this.access();
    if (!access)
      throw new ApplicationError(503, "READING_DISCOVERY_UNAVAILABLE", "Web discovery is not configured for this deployment.");
    const { config, key } = access;
    const queryUsed = topic && !query.includes(topic) ? `${query} ${topic}` : query;

    let results: ReadingSearchResult[];
    try {
      results = await this.clientFactory(config.baseUrl)
        .search(queryUsed, config.maxResults, key, AbortSignal.timeout(config.upstreamTimeoutMs));
    } catch {
      throw new ApplicationError(502, "READING_DISCOVERY_UPSTREAM_FAILED", "Web search upstream failed; no candidates were produced.");
    }
    const searchedAt = this.clock().toISOString();
    const hostOf = (url: string) => { try { return new URL(url).hostname; } catch { return ""; } };
    const plain = (): ReadingDiscoveryResult => ({
      query_used: queryUsed, basis: "search_only", searched_at: searchedAt,
      candidates: results.map((row) => ({
        title: row.title, url: row.url, source: hostOf(row.url),
        summary: clip(row.snippet, 200), topic, reason: "",
        excerpt: clip(row.excerpt, 2_000), published_at: row.publishedAt,
      })),
    });
    if (!results.length) return plain();

    // AI 筛选：只允许按序号引用搜索结果；失败就如实降级，不拿假摘要兜底。
    try {
      const scene = await this.resolveScene();
      const hard = LIGHTTICK_AI_SCENES.reading_discovery;
      const schema = {
        type: "object", additionalProperties: false, required: ["candidates"],
        properties: { candidates: { type: "array", minItems: 0, maxItems: results.length, items: {
          type: "object", additionalProperties: false, required: ["index", "summary", "topic", "reason"],
          properties: {
            index: { type: "integer", minimum: 1, maximum: results.length },
            summary: { type: "string", maxLength: 200 }, topic: { type: "string", maxLength: 20 },
            reason: { type: "string", maxLength: 120 },
          },
        } } },
      };
      const payload = {
        query, ...(topic ? { topic } : {}),
        // 带上节选开头：只按标题和一句摘要写中文摘要容易写空，给到原文开头才能写实。
        results: results.map((row, index) => ({ index: index + 1, title: row.title, url: row.url,
          snippet: clip(row.snippet, 300), excerpt: clip(row.excerpt, 800) })),
      };
      const user = `${LIGHTTICK_SCENE_PROMPTS.reading_discovery}\nOUTPUT_JSON_SCHEMA=${JSON.stringify(schema)}\nINPUT_JSON=${JSON.stringify(payload)}`;
      if (Buffer.byteLength(LIGHTTICK_SYSTEM_PROMPT + user) > Math.min(scene.maxContextTokens, hard.maxContextTokens))
        return plain();
      const result = await this.llm.complete({
        modelKey: scene.modelAlias,
        messages: [{ role: "system", content: LIGHTTICK_SYSTEM_PROMPT }, { role: "user", content: user }],
        maxTokens: Math.min(scene.maxOutputTokens, hard.maxOutputTokens), temperature: 0.2,
        signal: AbortSignal.timeout(Math.min(scene.timeoutMs, hard.timeoutMs)),
        usageOwner: { appId: owner.appId, userId: owner.userId },
        providerOptions: {
          zookLightTickTimeoutMs: Math.min(scene.timeoutMs, hard.timeoutMs),
          response_format: { type: "json_object" }, enable_thinking: false,
        },
      });
      const raw = parseLightTickJson(result.text);
      const rows = raw.candidates;
      if (!Array.isArray(rows) || rows.length > results.length) return plain();
      // AI 明确判定「没有值得读的」时返回空清单，仍是 ai_curated，不回落成原始结果。
      if (!rows.length) return { query_used: queryUsed, basis: "ai_curated", searched_at: searchedAt, candidates: [] };
      const candidates: ReadingDiscoveryCandidate[] = [];
      const used = new Set<number>();
      for (const row of rows) {
        if (!row || typeof row !== "object") return plain();
        const item = row as Record<string, unknown>;
        const index = item.index;
        if (!Number.isInteger(index) || (index as number) < 1 || (index as number) > results.length || used.has(index as number)) return plain();
        if (typeof item.summary !== "string" || !item.summary.trim() || [...item.summary].length > 200 ||
          typeof item.topic !== "string" || [...item.topic].length > 20 ||
          typeof item.reason !== "string" || [...item.reason].length > 120) return plain();
        used.add(index as number);
        const source = results[(index as number) - 1]!;
        candidates.push({
          title: source.title, url: source.url, source: hostOf(source.url),
          summary: item.summary.trim(), topic: item.topic.trim() || topic, reason: item.reason.trim(),
          excerpt: clip(source.excerpt, 2_000), published_at: source.publishedAt,
        });
      }
      return { query_used: queryUsed, basis: "ai_curated", searched_at: searchedAt, candidates };
    } catch {
      return plain();
    }
  }
}