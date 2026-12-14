import test from "node:test";
import assert from "node:assert/strict";
import { CourseReferenceSearch } from "../../src/modules/lighttick/learning/course-reference-search.ts";
import { defaultReadingDiscoveryConfig, type ReadingSearchClient } from "../../src/modules/lighttick/reading/reading-discovery.service.ts";

const access = { config: { ...defaultReadingDiscoveryConfig, enabled: true }, key: "test-key" };
const unavailable = { status: "unavailable", candidates: [] };
const course = {
  title: "Python Programming Course",
  url: "https://college.edu/courses/python",
  snippet: "The syllabus includes lectures and assignments.",
  excerpt: "",
  publishedAt: null,
};

function lookup(searchWithCoverage: ReadingSearchClient["searchWithCoverage"], config = async () => access) {
  return new CourseReferenceSearch(config, baseUrl => {
    assert.equal(baseUrl, access.config.baseUrl);
    return { searchWithCoverage };
  });
}

test("course lookup sends only a bounded topic and projects distinct course pages with outline evidence", async () => {
  const search = lookup(async (query, limit, key, signal) => {
    assert.equal(query, "Python 入门 (课程大纲 OR course syllabus)");
    assert.equal(limit, access.config.maxResults);
    assert.equal(key, access.key);
    assert.equal(signal.aborted, false);
    return {
      fixture: false,
      items: [
        { ...course, title: "Course catalog", url: "https://college.edu/", snippet: "Course syllabuses" },
        { ...course, url: "https://college.edu/blog/python-courses" },
        { ...course, title: "Learn Python", url: "https://publisher.org/learn-python", snippet: "A how-to article." },
        { ...course, url: "http://college.edu/courses/python" },
        { ...course, url: "https://person:secret@college.edu/courses/python" },
        { ...course, url: "https://192.0.2.1/courses/python" },
        { ...course, url: "https://college.internal/courses/python" },
        { ...course, url: `${course.url}?utm_source=search#overview` },
        { ...course, title: "Duplicate" },
        { ...course, title: "Python 程序设计公开课", url: "https://academy.org/mooc/python", snippet: "简介", excerpt: "课程大纲包括变量与函数。" + "字".repeat(500) },
        ...["data", "web", "statistics"].map(name => ({ ...course, url: `https://college.edu/courses/${name}` })),
      ],
    };
  });

  const result = await search.find(" Python   入门 ");
  assert.equal(result.status, "available");
  assert.deepEqual(result.candidates.map(item => item.url), [course.url, "https://academy.org/mooc/python", "https://college.edu/courses/data", "https://college.edu/courses/web"]);
  assert.deepEqual(result.candidates[0], { title: course.title, url: course.url, summary: course.snippet });
  assert.match(result.candidates[1]!.summary, /^课程大纲包括变量与函数。/);
  assert.equal([...result.candidates[1]!.summary].length, 400);
});

test("skips contact-like and oversize titles without resolving credentials or requesting search", async () => {
  let accesses = 0;
  const search = lookup(async () => assert.fail("unexpected upstream request"), async () => {
    accesses++;
    return access;
  });
  for (const title of ["", "📚", "字".repeat(73), "learn https://example.com/tools", "example.org", "class for learner@example.com", "contact 138-0013-8000", "site:example.org Python"]) {
    assert.deepEqual(await search.find(title), unavailable);
  }
  assert.equal(accesses, 0);
});

test("distinguishes no matches from unavailable upstream or fixture and honors cancellation", async () => {
  assert.deepEqual(await lookup(async () => ({ items: [], fixture: false })).find("Python"), { status: "no_matches", candidates: [] });
  assert.deepEqual(await lookup(async () => ({ items: [course], fixture: true })).find("Python"), unavailable);
  assert.deepEqual(await lookup(async () => { throw new Error("provider error"); }).find("Python"), unavailable);
  assert.deepEqual(await new CourseReferenceSearch(async () => undefined, () => assert.fail("unexpected client")).find("Python"), unavailable);

  const controller = new AbortController();
  const search = lookup(async (_query, _limit, _key, signal) => {
    controller.abort(new Error("work cancelled"));
    assert.equal(signal.aborted, true);
    return { items: [], fixture: false };
  });
  await assert.rejects(search.find("Python", controller.signal), /work cancelled/);
});
