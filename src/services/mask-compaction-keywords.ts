import type { ContentSafetyKeywordRule } from "../shared/types.ts";
import { normalizeSafetyText } from "./content-safety-helpers.ts";

// Preserve original spelling, line breaks and Pi message boundaries outside matches.
export function maskCompactionKeywords(text: string, rules: ContentSafetyKeywordRule[]) {
  const normalized = normalizeSafetyText(text);
  const terms = rules
    .filter((r) => r.enabled)
    .map((r) => normalizeSafetyText(r.term))
    .filter((term) => term && normalized.includes(term));
  if (!terms.length) return;
  const hits: Array<[number, number]> = [];
  // Only allocate offsets for a request that has actually matched.
  const offsets: number[] = [];
  let pos = 0,
    space = false;
  for (const char of text) {
    for (const unit of char.normalize("NFKC").toLowerCase()) {
      const white = /\s/u.test(unit);
      if (!white || (!space && offsets.length)) {
        for (let j = 0; j < unit.length; j++) offsets.push(pos);
      }
      space = white;
    }
    pos += char.length;
  }
  offsets.push(text.length);
  for (const term of terms) {
    for (let i = normalized.indexOf(term); i >= 0; i = normalized.indexOf(term, i + 1)) {
      const start = offsets[i],
        last = offsets[i + term.length - 1];
      if (start === undefined || last === undefined) return;
      hits.push([start, last + (text.codePointAt(last)! > 0xffff ? 2 : 1)]);
    }
  }
  hits.sort((a, b) => a[0] - b[0]);
  const parts: string[] = [];
  let cursor = 0;
  for (const [start, end] of hits) {
    if (start >= cursor) parts.push(text.slice(cursor, start), "**");
    cursor = Math.max(cursor, end);
  }
  parts.push(text.slice(cursor));
  const [first, end] = hits[0]!;
  return {
    text: parts.join(""),
    count: hits.length,
    excerpt: text.slice(Math.max(0, first - 32), Math.min(first + 96, end + 32)),
  };
}
