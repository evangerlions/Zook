import { badRequest } from "../shared/errors.ts";
import type {
  AiNovelDailyStatisticsRecord,
  AiNovelStatisticsSnapshotDailyInput,
  AiNovelStatisticsSnapshotRecord,
  WritingDetail,
} from "../shared/types/ai-novel-statistics.ts";

function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function invalid(field: string): never {
  return badRequest("REQ_INVALID_BODY", "Invalid statistics " + field + ".");
}

export function parseWritingDetail(
  body: Record<string, unknown>,
  daily: AiNovelStatisticsSnapshotDailyInput[],
  validateDate: (value: unknown, field: string) => string,
): WritingDetail {
  const detail: WritingDetail = {};
  if (body.books !== undefined) {
    if (!Array.isArray(body.books) || body.books.length > Math.min(4, Number(body.totalWorks))) invalid("books");
    const seen = new Set<string>();
    let previous = Number.MAX_SAFE_INTEGER;
    let remaining = Number(body.totalWords);
    detail.books = body.books.map((item) => {
      const { bookId, words } = item ?? {};
      if (typeof bookId !== "string" || !bookId.trim() || bookId.length > 256 ||
          bookId.includes("\0") || seen.has(bookId) || !validCount(words) ||
          words > previous || words > remaining) invalid("book ranking");
      seen.add(bookId);
      previous = words;
      remaining -= words;
      return { bookId, words };
    });
  }
  if (body.hourlyDate !== undefined || body.hourlyWords !== undefined) {
    const date = validateDate(body.hourlyDate, "hourlyDate");
    const hours = body.hourlyWords;
    if (!Array.isArray(hours) || hours.length !== 24 || !hours.every(validCount) ||
        hours.reduce((n, v) => n + v, 0) !== (daily.find(item => item.date === date)?.words ?? 0)) {
      invalid("hourlyWords");
    }
    detail.hourlyDate = date;
    detail.hourlyWords = hours;
  }
  return detail;
}

export function dailySources(day?: AiNovelDailyStatisticsRecord) {
  const chatTokens = day?.chatTokens ?? 0;
  const embeddingTokens = day?.embeddingTokens ?? 0;
  return chatTokens + embeddingTokens === (day?.tokens ?? 0)
    ? { chatTokens, embeddingTokens } : {};
}

export function todayHours(
  today: string,
  snapshot?: AiNovelStatisticsSnapshotRecord,
  day?: AiNovelDailyStatisticsRecord,
) {
  if (snapshot?.hourlyDate !== today || !snapshot.hourlyWords) return undefined;
  const hours = snapshot.hourlyWords.map((words, hour) => ({
    hour, words, tokens: day?.hourlyTokens?.[hour] ?? 0,
  }));
  if (hours.reduce((n, v) => n + v.tokens, 0) !== (day?.tokens ?? 0) ||
      hours.reduce((n, v) => n + v.words, 0) !== (day?.words ?? 0)) return undefined;
  return hours;
}
