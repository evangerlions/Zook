import { XMLParser } from "fast-xml-parser";
import type { ReadingSearchResult } from "./reading-discovery.service.ts";

const TECH = "最近科技热门";
const PSYCHOLOGY = "心理与情绪";
const SOCIETY = "社会观察";
const LEARNING = "认知与学习";
const GROWTH = "自我成长";

type Source = { domain: string; name: string; language: "zh" | "en"; feed?: string; topics: string[] };

const sources: Source[] = [
  { domain: "sspai.com", name: "少数派", language: "zh", feed: "https://sspai.com/feed", topics: [TECH] },
  { domain: "ruanyifeng.com", name: "阮一峰的网络日志", language: "zh", topics: [TECH, LEARNING] },
  { domain: "psych.ac.cn", name: "中国科学院心理研究所", language: "zh", topics: [PSYCHOLOGY, LEARNING, GROWTH] },
  { domain: "news.mit.edu", name: "MIT News", language: "en", feed: "https://news.mit.edu/rss/feed", topics: [TECH] },
  { domain: "quantamagazine.org", name: "Quanta Magazine", language: "en", feed: "https://www.quantamagazine.org/feed/", topics: [TECH] },
  { domain: "ourworldindata.org", name: "Our World in Data", language: "en", topics: [SOCIETY] },
  { domain: "learningscientists.org", name: "The Learning Scientists", language: "en", feed: "https://www.learningscientists.org/blog?format=rss", topics: [LEARNING] },
  { domain: "greatergood.berkeley.edu", name: "Greater Good", language: "en", feed: "https://greatergood.berkeley.edu/site/rss", topics: [PSYCHOLOGY, GROWTH, SOCIETY] },
  { domain: "go.dev", name: "The Go Blog", language: "en", topics: [TECH] },
  { domain: "swift.org", name: "Swift Blog", language: "en", topics: [TECH] },
];

export const readingSources = sources.map(({ domain, name, language }) => ({ domain, name, language }));

type CatalogArticle = ReadingSearchResult & { topics: string[] };

function article(title: string, url: string, snippet: string, publishedAt: string | null, topics: string[]): CatalogArticle {
  return { title, url, snippet, publishedAt, topics, excerpt: "" };
}

const selectedArticles = [
  article("科技爱好者周刊（第 202 期）：三个有启发的学习方法", "https://www.ruanyifeng.com/blog/2022/04/weekly-issue-202.html",
    "从笔记、反复练习和兴趣的角度讨论如何学习。", null, [LEARNING, GROWTH]),
  article("Learn How to Study Using Spaced Practice", "https://www.learningscientists.org/blog/2016/7/21-1",
    "介绍如何把复习分散到多次学习活动中，便于长期记忆。", "2016-07-21", [LEARNING]),
  article("我的生成学习方法", "https://sspai.com/post/84626",
    "介绍自我解释、费曼学习和整理笔记的实际做法。", null, [LEARNING, GROWTH]),
  article("Go Concurrency Patterns: Pipelines and cancellation", "https://go.dev/blog/pipelines",
    "Go 官方团队演示并发流水线，以及如何取消上游工作。", "2014-03-13", [TECH]),
  article("Swift 6.2 Released", "https://www.swift.org/blog/swift-6.2-released/",
    "Swift 官方博客介绍语言、工具和并发编程方面的更新。", "2025-09-15", [TECH]),
  article("To Understand AI, Watch How It Evolves", "https://www.quantamagazine.org/to-understand-ai-watch-how-it-evolves-20250924/",
    "采访研究者，讨论从模型训练过程理解神经网络行为的方法。", "2025-09-24", [TECH]),
  article("Loneliness and Social Connections", "https://ourworldindata.org/social-connections-and-loneliness",
    "梳理社会联系与孤独感的跨国数据，讨论它们与幸福感的关系。", null, [SOCIETY, PSYCHOLOGY]),
  article("Happiness and Life Satisfaction", "https://ourworldindata.org/happiness-and-life-satisfaction",
    "利用跨国调查分析生活满意度的差异及主观幸福感的测量局限。", null, [SOCIETY, PSYCHOLOGY]),
  article("自我控制减少拖延行为的认知神经机制",
    "https://journal.psych.ac.cn/xlkxjz/article/2023/1671-3710/1671-3710-31-9-1560.shtml",
    "综述自我控制与拖延的研究，讨论任务预期、情绪和时间决策。", null, [PSYCHOLOGY, GROWTH]),
  article("Self-Compassion Could Help You Be More Tolerant of Others",
    "https://greatergood.berkeley.edu/article/item/self_compassion_could_help_you_be_more_tolerant_of_others",
    "介绍一项关于自我关怀与接纳他人之间关系的研究。", "2023-01-09", [PSYCHOLOGY, SOCIETY, GROWTH]),
];

export function matchesReadingDomain(url: string, domain: string): boolean {
  const host = new URL(url).hostname;
  return host === domain || host.endsWith("." + domain);
}

const xml = new XMLParser({ processEntities: false, parseTagValue: false, maxNestedTags: 60 });
const plain = (input: unknown, limit: number) => typeof input === "string"
  ? input.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/<[^>]*>/g, " ")
      .replace(/&(?:amp|quot|apos|#39|nbsp);/g, item => ({ "&amp;": "&", "&quot;": '"', "&apos;": "'", "&#39;": "'", "&nbsp;": " " })[item]!)
      .replace(/\s+/g, " ").trim().slice(0, limit)
  : "";

export function readSourceFeed(body: string, source: Source): CatalogArticle[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(body)) return [];
  const item = xml.parse(body)?.rss?.channel?.item;
  const items = Array.isArray(item) ? item : item ? [item] : [];
  return items.slice(0, 24).flatMap((row: Record<string, unknown>) => {
    if (!row || typeof row !== "object") return [];
    const title = plain(row.title, 200);
    const link = plain(row.link, 2049);
    const date = typeof row.pubDate === "string" ? Date.parse(row.pubDate) : NaN;
    try {
      const url = new URL(link);
      if (!title || link.length > 2048 || url.protocol !== "https:" || url.username || url.password ||
        !matchesReadingDomain(url.href, source.domain) || url.pathname === "/") return [];
      url.hash = "";
      return [article(title, url.href, plain(row.description, 300), Number.isFinite(date) ? new Date(date).toISOString() : null, source.topics)];
    } catch {
      return [];
    }
  });
}

const searchText = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const knownTopics = new Set([TECH, PSYCHOLOGY, SOCIETY, LEARNING, GROWTH]);
const distinct = (items: CatalogArticle[]) => items.filter((item, index) => items.findIndex(other => other.url === item.url) === index);

export class ReadingSourceCatalog {
  private readonly feedCache = new Map<string, { expires: number; items: Promise<CatalogArticle[]> }>();

  constructor(private readonly fetchFeed: typeof fetch = fetch, private readonly clock = Date.now) {}

  private async requestFeed(source: Source): Promise<CatalogArticle[]> {
    try {
      const response = await this.fetchFeed(source.feed!, { redirect: "error", signal: AbortSignal.timeout(3600),
        headers: { accept: "application/rss+xml, application/xml, text/xml" } });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return [];
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 512_000) return [];
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      return readSourceFeed(Buffer.concat(chunks).toString("utf8"), source);
    } catch {
      return [];
    }
  }

  private recent(source: Source) {
    const now = this.clock();
    const cached = this.feedCache.get(source.domain);
    if (cached && cached.expires > now) return cached.items;
    const entry = { expires: now + 10 * 60_000, items: this.requestFeed(source) };
    this.feedCache.set(source.domain, entry);
    void entry.items.then(items => { if (!items.length) entry.expires = now + 60_000; });
    return entry.items;
  }

  async find(query: string, domain: string, recommendations: boolean): Promise<CatalogArticle[]> {
    const scope = domain ? sources.filter(source => source.domain === domain || source.domain.endsWith("." + domain) ||
      domain.endsWith("." + source.domain)) : sources;
    const withinScope = (item: CatalogArticle) => !domain || matchesReadingDomain(item.url, domain);
    const topic = knownTopics.has(query);
    const matchingFeeds = scope.filter(source => source.feed && (!topic || source.topics.includes(query)));
    const recent = (await Promise.all(matchingFeeds.map(source => this.recent(source)))).flat().filter(withinScope);
    const seeds = selectedArticles.filter(item => withinScope(item) && (!topic || item.topics.includes(query)));
    if (recommendations) {
      const current = recent.filter(item => item.publishedAt && !/^(社区速递|派早报)|购物地图/.test(item.title) &&
        Date.parse(item.publishedAt) >= this.clock() - 45 * 86_400_000 && Date.parse(item.publishedAt) <= this.clock());
      const sorted = current.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
      const grouped = scope.map(source => sorted.filter(item => matchesReadingDomain(item.url, source.domain)));
      return distinct([...grouped.flatMap(items => items.slice(0, 1)), ...seeds.slice(0, 3),
        ...grouped.flatMap(items => items.slice(1, 2)), ...seeds.slice(3)]).slice(0, 10);
    }
    if (topic) {
      return distinct([...(query === TECH ? recent.filter(item => !item.publishedAt || Date.parse(item.publishedAt) <= this.clock()).slice(0, 3) : []),
        ...seeds, ...recent]).slice(0, 10);
    }
    const input = searchText(query);
    if (input.length < 2) return [];
    const exact = (item: CatalogArticle) => searchText(item.title) === input;
    return distinct([...seeds, ...recent]).filter(item => searchText(item.title + " " + item.snippet).includes(input))
      .sort((a, b) => Number(exact(b)) - Number(exact(a))).slice(0, 10);
  }
}
