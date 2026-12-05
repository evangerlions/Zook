import assert from "node:assert/strict";
import { test } from "node:test";
import { ReadingTranslationService } from "../../src/modules/lighttick/reading/reading-translation.service.ts";
import { readingLanguage } from "../../src/modules/lighttick/reading/reading-language.ts";
import type { LightTickRepository } from "../../src/modules/lighttick/lighttick.repository.ts";

const owner = { appId: "lighttick", userId: "reader" } as const;
const passage = "This short passage describes how to learn from an example.";

test("translation checks ownership, language and revision and sends only the selected source passage", async () => {
  const article = { revision: 2, language: "zh" as const, bodyKind: "full", body: passage,
    bodyMarkdown: "## Introduction\n\n" + passage, summary: "Private library annotation" };
  const requests: string[] = [];
  const repo = {
    getReadingArticle: async (who: typeof owner) => who.userId === owner.userId ? article : undefined,
    personalModels: { get: async () => undefined },
  } as unknown as LightTickRepository;
  const translator = new ReadingTranslationService(repo, { complete: async (request) => {
    requests.push(request.messages[1]!.content as string);
    return { text: JSON.stringify({ translation: "这段说明如何从一个例子里学习。", notes: ["learn from 表示从……中学习。"] }) } as never;
  } }, async () => ({ modelAlias: "test", timeoutMs: 5_000, maxOutputTokens: 1000 }), async () => {});
  assert.equal(readingLanguage(article), "en");
  const start = article.bodyMarkdown.indexOf(passage);
  const request = { revision: 2, start, end: start + passage.length };
  await assert.rejects(() => translator.translate({ ...owner, userId: "other" }, "article", request), { statusCode: 404 });
  await assert.rejects(() => translator.translate(owner, "article", { ...request, revision: 1 }), { statusCode: 409 });
  await assert.rejects(() => translator.translate(owner, "article", { ...request, end: request.end + 1 }), { statusCode: 422 });
  const result = await translator.translate(owner, "article", request);
  assert.deepEqual(requests, ["INPUT_JSON=" + JSON.stringify({ excerpt: passage })]);
  assert.equal(result.notes.length, 1);
  assert.equal(readingLanguage({ language: "en", body: "这里我们介绍如何从案例中学习，并用代码 for 处理剩余步骤。" }), "zh");
});
