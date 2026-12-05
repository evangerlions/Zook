import assert from "node:assert/strict";
import test from "node:test";
import { createApplication } from "../support/create-test-application.ts";
import { usesScopedRequestTransactions } from "../../src/app/scoped-request-transactions.ts";
import type { LightTickOwner } from "../../src/modules/lighttick/lighttick.types.ts";
import type { LightTickReadingArticleRow } from "../../src/modules/lighttick/reading/reading.types.ts";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";

function readingRepository() {
  const articles = new Map<string, LightTickReadingArticleRow>();
  const key = (userId: string, id: string) => `${userId}:${id}`;
  return Object.assign(new InMemoryLightTickRepository(), {
    async getReadingArticle(owner: LightTickOwner, id: string) {
      return articles.get(key(owner.userId, id));
    },
    async findReadingArticleByUrlHash(owner: LightTickOwner, urlHash: string) {
      return [...articles.values()].find(row => row.userId === owner.userId && row.urlHash === urlHash);
    },
    async saveReadingArticle(row: LightTickReadingArticleRow, expectedRevision?: number) {
      const id = key(row.userId, row.id);
      assert.equal(articles.get(id)?.revision, expectedRevision);
      const saved = { ...row, revision: (expectedRevision ?? 0) + 1 };
      articles.set(id, saved);
      return saved;
    },
  });
}

test("LightTick article edits can complete during translation and make the old result stale", async t => {
  const runtime = await createApplication({ lighttickEnabled: true, lighttickRepository: readingRepository() });
  const ready = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { services } = runtime;
    await services.appRegistryService.ensureMembership("lighttick", "user_alice");
    const token = services.tokenService.issueAccessToken("user_alice", "lighttick");
    const headers = { authorization: `Bearer ${token}`, "X-App-Id": "lighttick" };
    const text = "This paragraph is long enough to translate.";
    const articles = "/api/v1/lighttick/reading/articles";
    const created = await runtime.app.handle({
      method: "POST", path: articles, headers,
      body: { url: "https://example.test/article", title: "An article", language: "en", body: text, body_kind: "full" },
    });
    assert.equal(created.statusCode, 200);
    const { id, revision } = created.body.data.article;
    const article = `${articles}/${id}`;
    const translation = `${article}/translation`;
    assert.equal(usesScopedRequestTransactions({ method: "GET", path: translation }), false);
    assert.equal(usesScopedRequestTransactions({ method: "PATCH", path: article }), false);

    let waitForEdit = false;
    t.mock.method(services.lighttickRuntime.personalModelDispatcher!, "complete", async () => {
      if (waitForEdit) {
        ready.resolve();
        await finish.promise;
      }
      return { text: JSON.stringify({ translation: "这是一段用来测试翻译的文字。", notes: [] }) };
    });
    const translate = () => runtime.app.handle({
      method: "POST", path: translation, headers, body: { revision, start: 0, end: text.length },
    });
    const first = await translate();
    assert.equal(first.statusCode, 200);
    assert.equal(first.body.data.translation, "这是一段用来测试翻译的文字。");

    waitForEdit = true;
    const pending = translate();
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The article edit waited on the translation's database lock")), 2000);
    });
    try {
      await Promise.race([ready.promise, deadline, pending.then(() => assert.fail("Translation never reached the provider"))]);
      const edit = await Promise.race([runtime.app.handle({
        method: "PATCH", path: article, headers, body: { base_version: revision, body: "The source text changed." },
      }), deadline]);
      assert.equal(edit.statusCode, 200);
    } finally {
      clearTimeout(timer);
      finish.resolve();
      await pending;
    }
    const stale = await pending;
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.body.code, "LIGHTTICK_VERSION_CONFLICT");
  } finally {
    await runtime.close();
  }
});
