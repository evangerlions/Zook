import type { LightTickReadingArticleRow } from "./reading.types.ts";

export function readingLanguage(article: Pick<LightTickReadingArticleRow, "body" | "bodyMarkdown" | "language">) {
  const text = (article.bodyMarkdown?.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm, "") ?? article.body).slice(0, 12_000);
  const han = (text.match(/\p{Script=Han}/gu) ?? []).length;
  const words = (text.match(/\b[a-z]{2,}\b/gi) ?? []).length;
  if (han >= 12 && han * 2 >= words) return "zh";
  if (words >= 8 && words >= han * 2) return "en";
  return article.language;
}
