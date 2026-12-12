import { isIP } from "node:net";
import { ReadingSearchClient, type ReadingDiscoveryAccess, type ReadingSearchResult } from "../reading/reading-discovery.service.ts";

export interface CourseReference {
  title: string;
  url: string;
  summary: string;
}

export interface CourseReferenceSearchResult {
  status: "available" | "no_matches" | "unavailable";
  candidates: CourseReference[];
}

const maxTopicLength = 72;
const maxCandidates = 4;
export const courseReferenceTimeoutMs = 5_000;
const courseTitle = /\b(?:course|syllabus|curriculum)\b|课程|课纲|公开课|教学大纲/i;
const coursePath = /\/(?:courses?|syllabus|curriculum|classes|mooc)(?:\/|-)[^/]/i;
const outlineEvidence = /\b(?:syllabus|prerequisites?|lectures?|assignments?|modules?|learning outcomes?)\b|课程大纲|教学大纲|课程目标|先修|教学安排|课程内容|适用人群|课时/i;

const compact = (value: string) => value.replace(/\s+/gu, " ").trim();
const clipped = (value: string, length: number) => [...compact(value)].slice(0, length).join("");

function courseQuery(title: string): string | undefined {
  const topic = compact(title.normalize("NFKC"));
  // Send the short topic only. Do not forward links, handles, or contact-like titles.
  const domain = /\b[a-z\d-]+(?:\.[a-z\d-]+)*\.(?:com|net|org|edu|cn|io|ai|dev)\b/i;
  if ([...topic].length > maxTopicLength || !/[\p{L}\p{N}]/u.test(topic) ||
      /[@\u0000-\u001f\u007f]|https?:|:\/\/|www\.|\b(?:site|inurl|intitle|filetype):|\d(?:[\s-]*\d){6}/i.test(topic) || domain.test(topic)) return;
  return `${topic} (课程大纲 OR course syllabus)`;
}

function publicCourseReference(row: ReadingSearchResult): CourseReference | undefined {
  const title = clipped(row.title, 200);
  if (!title || !row.url.startsWith("https://") || row.url.length > 2_048) return;
  const url = URL.parse(row.url);
  if (!url || url.username || url.password || url.port || !url.hostname.includes(".") ||
      isIP(url.hostname) || /\.(?:local|localhost|internal)\.?$/i.test(url.hostname)) return;
  if (url.pathname === "/" || /^\/(?:blog|news|article[s]?)\//i.test(url.pathname)) return;
  const evidence = `${row.snippet}\n${row.excerpt}`;
  if (!(coursePath.test(url.pathname) || courseTitle.test(title)) || !outlineEvidence.test(`${title}\n${evidence}`)) return;
  const summary = clipped(outlineEvidence.test(row.excerpt) && !outlineEvidence.test(row.snippet)
    ? row.excerpt : row.snippet || row.excerpt, 400);
  if (!summary) return;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|gclid$|fbclid$)/i.test(key)) url.searchParams.delete(key);
  }
  return { title, url: url.href, summary };
}

export class CourseReferenceSearch {
  constructor(
    private readonly access: () => Promise<ReadingDiscoveryAccess | undefined>,
    private readonly client: (baseUrl: string) => Pick<ReadingSearchClient, "searchWithCoverage"> = baseUrl => new ReadingSearchClient(baseUrl),
  ) {}

  async find(title: string, signal?: AbortSignal): Promise<CourseReferenceSearchResult> {
    signal?.throwIfAborted();
    const query = courseQuery(title);
    if (!query) return { status: "unavailable", candidates: [] };
    try {
      const access = await this.access();
      signal?.throwIfAborted();
      if (!access?.config.enabled || !access.key.trim()) return { status: "unavailable", candidates: [] };
      const { config, key } = access;
      const timeout = AbortSignal.timeout(Math.min(config.upstreamTimeoutMs, courseReferenceTimeoutMs));
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const { items, fixture } = await this.client(config.baseUrl).searchWithCoverage(query, config.maxResults, key, requestSignal);
      signal?.throwIfAborted();
      if (fixture || timeout.aborted) return { status: "unavailable", candidates: [] };
      const candidates = new Map<string, CourseReference>();
      for (const row of items) {
        const course = publicCourseReference(row);
        if (course && !candidates.has(course.url)) candidates.set(course.url, course);
        if (candidates.size === maxCandidates) break;
      }
      return { status: candidates.size ? "available" : "no_matches", candidates: [...candidates.values()] };
    } catch {
      signal?.throwIfAborted();
      return { status: "unavailable", candidates: [] };
    }
  }
}
