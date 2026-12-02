import TurndownService from "turndown";
import { ApplicationError } from "../../../shared/errors.ts";

/**
 * 站内阅读的正文抓取。
 *
 * 只做一件事：把用户收藏的公开网页抓回来，抽出「像正文的那部分」。
 * 三条边界写在最前面，避免以后有人把它当成万能浏览器：
 * 1. 只抓 http/https 公网地址，内网/本机地址一律拒绝（防 SSRF）；
 * 2. 不执行 JS：需要登录、强依赖前端渲染的页面会抓不到正文，此时如实报
 *    READING_FETCH_EMPTY，不拿导航文字凑数；
 * 3. 抓不到就保留原有摘要/节选，不覆盖、不假装成功。
 */

const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MIN_TEXT = 200;

const PRIVATE_HOST = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|.*\.local$|.*\.internal$)/i;

export interface FetchedDocument {
  text: string;
  markdown?: string;
  title: string;
  finalUrl: string;
  contentType: string;
  bytes: number;
}

/** 只允许公网 http/https；带账号密码的 URL 直接拒绝，免得把凭证带出去。 */
export function assertFetchableUrl(input: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw new ApplicationError(422, "READING_FETCH_BLOCKED", "链接不完整，没法抓正文。");
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new ApplicationError(422, "READING_FETCH_BLOCKED", "只抓公网 http/https 链接。");
  /**
   * 内网默认一律拒绝。仅本地验收时可用 `LIGHTTICK_READING_FETCH_ALLOW_HOSTS`
   * 显式放行（逗号分隔，支持 host 或 host:port），生产不要设置。
   */
  const allow = (process.env.LIGHTTICK_READING_FETCH_ALLOW_HOSTS ?? "")
    .split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  const hostPort = `${parsed.hostname.toLowerCase()}:${parsed.port || (parsed.protocol === "https:" ? "443" : "80")}`;
  const allowed = allow.includes(parsed.hostname.toLowerCase()) || allow.includes(hostPort);
  if (PRIVATE_HOST.test(parsed.hostname) && !allowed)
    throw new ApplicationError(422, "READING_FETCH_BLOCKED", "本机和内网地址不会被抓取。");
  return parsed;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ",
  hellip: "…", mdash: "—", ndash: "–", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’",
  middot: "·", copy: "©", reg: "®", trade: "™",
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1]?.toLowerCase() === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

/** 候选区域的纯文本长度，用来判断 <article>/<main> 是不是真的装了正文。 */
function textWeight(html: string): number {
  return decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, "").length;
}

function pickRegion(html: string): string {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(head|script|style|noscript|svg|iframe|form|nav|header|footer|aside|template)\b[\s\S]*?<\/\1>/gi, " ");
  for (const tag of ["article", "main"]) {
    const matches = [...cleaned.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi"))];
    const best = matches.map((match) => match[1] ?? "").sort((a, b) => textWeight(b) - textWeight(a))[0];
    if (best && textWeight(best) >= 400) return best;
  }
  return cleaned;
}

/**
 * 从 HTML 抽正文：块级标签换行、去标签、解实体、按行清理。
 * 不做「智能」分段，宁可老实多留空行，也不要为了排版把正文删掉。
 */
export function extractReadableText(html: string): { title: string; text: string; markdown: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
    ?? /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i.exec(html)
    ?? /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  const title = titleMatch ? decodeEntities(titleMatch[1]!.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() : "";

  const region = pickRegion(html);
  const withBreaks = region
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|main|h[1-6]|li|blockquote|pre|tr|figure|figcaption|td|th|ul|ol)>/gi, "\n")
    .replace(/<(p|div|section|article|main|h[1-6]|li|blockquote|pre|tr|figure|figcaption|td|th|ul|ol)\b[^>]*>/gi, "\n");
  const plain = decodeEntities(withBreaks.replace(/<[^>]+>/g, " "));

  const seen = new Set<string>();
  const lines: string[] = [];
  for (const raw of plain.split(/\r?\n/)) {
    const line = raw.replace(/[\t\f\v\u00a0\u3000]+/g, " ").replace(/ {2,}/g, " ").trim();
    if (!line) continue;
    // 「首页」「分享」这类两三个字的残渣丢掉；四字以上、带标点的短句可能是正文或小标题，保留。
    const cjk = (line.match(/[\u4e00-\u9fff]/g) ?? []).length;
    if (line.length < 4 && cjk < 4 && !/[。！？.!?：:，,；;]/.test(line)) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
  }
  const text = lines.join("\n\n").trim();
  const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  converter.addRule("articleLinkText", { filter: "a", replacement: (content) => content });
  converter.addRule("omitRemoteMedia", {
    filter: ["img", "picture", "video", "audio", "button", "script", "style", "iframe", "svg"],
    replacement: () => "",
  });
  return { title, text, markdown: converter.turndown(region) };
}

function charsetOf(contentType: string, head: string): string {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  const fromMeta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1]
    ?? /<meta[^>]+content=["'][^"']*charset=([\w-]+)/i.exec(head)?.[1];
  return (fromHeader ?? fromMeta ?? "utf-8").toLowerCase();
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, 4096));
  const label = charsetOf(contentType, head);
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

export async function fetchReadableDocument(
  input: string,
  options: { timeoutMs?: number; maxBytes?: number; fetchImpl?: typeof fetch } = {},
): Promise<FetchedDocument> {
  const url = assertFetchableUrl(input);
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const doFetch = options.fetchImpl ?? fetch;
    /**
     * 手动跟随重定向：每一跳都重新过 assertFetchableUrl，避免「公网链接 302 到
     * 127.0.0.1 / 云元数据地址」绕过入口的 SSRF 校验。
     */
    let current = url;
    let response: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      response = await doFetch(current, {
        redirect: "manual",
        signal: controller.signal,
        headers: {
          accept: "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8",
          "accept-language": "zh-CN,zh;q=0.9,en;q=0.7",
          "user-agent": "LightTickReader/1.0 (personal read-later; contact: local)",
        },
      });
      if (!REDIRECT_STATUS.has(response.status)) break;
      const location = response.headers.get("location");
      if (!location)
        throw new ApplicationError(502, "READING_FETCH_FAILED", "原站重定向没有给地址，正文没抓到。");
      await response.body?.cancel().catch(() => {});
      if (hop === MAX_REDIRECTS)
        throw new ApplicationError(502, "READING_FETCH_FAILED", "原站重定向次数过多，正文没抓到。");
      current = assertFetchableUrl(new URL(location, current).toString());
    }
    if (!response) throw new ApplicationError(502, "READING_FETCH_FAILED", "抓取正文失败，原站可能拒绝了请求。");
    if (!response.ok)
      throw new ApplicationError(502, "READING_FETCH_FAILED", `原站返回 ${response.status}，正文没抓到。`);
    const contentType = response.headers.get("content-type") ?? "";
    if (!/text\/html|text\/plain|application\/xhtml/i.test(contentType))
      throw new ApplicationError(422, "READING_FETCH_EMPTY", "这个链接不是网页正文，没法转成站内阅读。");
    const raw = new Uint8Array(await response.arrayBuffer());
    const bytes = raw.slice(0, maxBytes);
    const html = decodeBody(bytes, contentType);
    const { title, text, markdown } = /text\/plain/i.test(contentType)
      ? { title: "", text: html.replace(/\n{3,}/g, "\n\n").trim(), markdown: undefined }
      : extractReadableText(html);
    return { text, markdown, title, finalUrl: response.url || current.toString(), contentType, bytes: bytes.length };
  } catch (error) {
    if (error instanceof ApplicationError) throw error;
    const aborted = (error as { name?: string })?.name === "AbortError";
    throw new ApplicationError(502, "READING_FETCH_FAILED",
      aborted ? "原站 12 秒内没有响应，正文没抓到。" : "抓取正文失败，原站可能拒绝了请求。");
  } finally {
    clearTimeout(timer);
  }
}

export function isUsableText(text: string): boolean {
  return text.replace(/\s+/g, "").length >= MIN_TEXT;
}
