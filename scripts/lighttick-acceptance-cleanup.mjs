import { writeFileSync } from "node:fs";
import { Client } from "pg";

/**
 * 清理本地验收产生的临时数据（默认只列清单，加 --apply 才删除）。
 *
 * 覆盖两类污染：
 * 1. 学习页「其他已发布课节」里的验收课：没有正式课程路由、标题是脚本生成的前缀；
 * 2. 阅读库里验收脚本收录的测试文章：标题带固定前缀或 run 标记。
 *
 * 用法：
 *   node scripts/lighttick-acceptance-cleanup.mjs            # 只输出清单到 /tmp
 *   node scripts/lighttick-acceptance-cleanup.mjs --apply    # 真正删除
 *
 * 环境变量：
 *   DATABASE_URL（默认本地 zook_local_integration）
 *   LIGHTTICK_DEV_BASE_URL / LIGHTTICK_DEV_ACCOUNT / LIGHTTICK_DEV_PASSWORD
 *   LIGHTTICK_CLEANUP_MANIFEST（默认 /tmp/lighttick-acceptance-cleanup.json）
 */

const apply = process.argv.includes("--apply");
const databaseUrl = process.env.DATABASE_URL ?? "postgresql://hao@127.0.0.1:5432/zook_local_integration";
const baseUrl = (process.env.LIGHTTICK_DEV_BASE_URL ?? "http://127.0.0.1:3101").replace(/\/$/, "");
const account = process.env.LIGHTTICK_DEV_ACCOUNT ?? "alice@example.com";
const password = process.env.LIGHTTICK_DEV_PASSWORD ?? "Password1234";
const manifestPath = process.env.LIGHTTICK_CLEANUP_MANIFEST ?? "/tmp/lighttick-acceptance-cleanup.json";

const LEARNING_TITLE = /^(接续验收课节\s|工作汇报闭环\s|P0 工作汇报闭环验收$|Hello$)/;
const READING_TITLE = /^(阅读验收|闭环文章|冒烟文章|候选\s*[0-9]|整理验收|最近科技热门|导读重测|验收导读|验收文章|后加的文章|只有摘要的文章|边界-|抓正文验收|薄页面验收|内网验收)/;

function log(step, detail) {
  console.log(`${step}: ${JSON.stringify(detail)}`);
}

async function readingArticles() {
  const login = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-app-id": "lighttick", "x-client-platform": "web" },
    body: JSON.stringify({ appId: "lighttick", account, password, clientType: "app" }),
  });
  if (!login.ok) throw new Error(`login failed: ${login.status}`);
  const token = (await login.json()).data.accessToken;
  const headers = { authorization: `Bearer ${token}`, "x-app-id": "lighttick", "x-client-platform": "web" };
  const items = [];
  for (let offset = 0; ; ) {
    const response = await fetch(`${baseUrl}/api/v1/lighttick/reading/articles?limit=200&offset=${offset}`, { headers });
    if (!response.ok) throw new Error(`list articles failed: ${response.status}`);
    const page = (await response.json()).data;
    items.push(...page.items);
    if (!page.has_more) break;
    offset = items.length;
  }
  return { token, headers, items };
}

const db = new Client({ connectionString: databaseUrl });
await db.connect();

try {
  const collections = (await db.query(
    `SELECT c.id, c.title, count(l.id)::int AS lessons
       FROM zook_lighttick_learning_collections c
       LEFT JOIN zook_lighttick_native_lessons l
         ON l.app_id = c.app_id AND l.user_id = c.user_id AND l.collection_id = c.id
      WHERE c.user_id = 'user_alice'
        AND NOT EXISTS (
          SELECT 1 FROM zook_lighttick_learning_routes r
           WHERE r.app_id = c.app_id AND r.user_id = c.user_id AND r.id = c.id)
      GROUP BY c.id, c.title
      ORDER BY c.title`,
  )).rows;
  const targets = collections.filter((row) => LEARNING_TITLE.test(row.title));
  const lessons = targets.length
    ? (await db.query(
        `SELECT id, collection_id, title, published_version
           FROM zook_lighttick_native_lessons
          WHERE user_id = 'user_alice' AND collection_id = ANY($1::text[])`,
        [targets.map((row) => row.id)],
      )).rows
    : [];

  const reading = await readingArticles();
  const articles = reading.items.filter((item) => READING_TITLE.test(item.title));

  const manifest = {
    generated_at: new Date().toISOString(),
    apply,
    learning: { collections: targets, lessons },
    reading: { total: reading.items.length, matched: articles.length, articles: articles.map(({ id, title, url }) => ({ id, title, url })) },
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  log("manifest", { path: manifestPath, learning_collections: targets.length, learning_lessons: lessons.length, reading_matched: articles.length, reading_total: reading.items.length });

  if (!apply) {
    log("dry-run", { hint: "加 --apply 才会删除；清单已写入文件" });
  } else {
    await db.query("BEGIN");
    try {
      const lessonIds = lessons.map((lesson) => lesson.id);
      if (lessonIds.length) {
        for (const table of [
          "zook_lighttick_learning_route_lessons",
          "zook_lighttick_lesson_design",
          "zook_lighttick_lesson_teaching",
          "zook_lighttick_native_learning_history",
          "zook_lighttick_native_learning_private",
          "zook_lighttick_tutor_observations",
        ]) {
          const removed = await db.query(`DELETE FROM ${table} WHERE lesson_id = ANY($1::text[])`, [lessonIds]);
          if (removed.rowCount) log("deleted", { table, rows: removed.rowCount });
        }
        const publications = await db.query("DELETE FROM zook_lighttick_lesson_publications WHERE lesson_id = ANY($1::text[])", [lessonIds]);
        log("deleted", { table: "zook_lighttick_lesson_publications", rows: publications.rowCount });
        const removedLessons = await db.query("DELETE FROM zook_lighttick_native_lessons WHERE id = ANY($1::text[])", [lessonIds]);
        log("deleted", { table: "zook_lighttick_native_lessons", rows: removedLessons.rowCount });
      }
      if (targets.length) {
        const removedCollections = await db.query("DELETE FROM zook_lighttick_learning_collections WHERE id = ANY($1::text[])", [targets.map((row) => row.id)]);
        log("deleted", { table: "zook_lighttick_learning_collections", rows: removedCollections.rowCount });
      }
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }

    let deleted = 0;
    for (const article of articles) {
      const response = await fetch(`${baseUrl}/api/v1/lighttick/reading/articles/${encodeURIComponent(article.id)}`, {
        method: "DELETE", headers: reading.headers,
      });
      if (!response.ok) throw new Error(`delete article ${article.id} failed: ${response.status}`);
      deleted += 1;
    }
    log("deleted", { table: "zook_lighttick_reading_articles", rows: deleted });
  }
} finally {
  await db.end();
}
