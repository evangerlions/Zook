import { writeFileSync } from "node:fs";
import { Client } from "pg";

/**
 * 清理本地验收产生的测试数据（默认只列清单，加 --apply 才删除）。
 *
 * 覆盖：
 * 1. 学习页：验收课程（含正式路由的 AI 验收课）、重复生成的「结构化思维」、无路由的临时验收课；
 * 2. 阅读库：验收脚本收录的测试文章；
 * 3. 验收脚本留下的目标、学习笔记、复盘。
 *
 * 保留：Python 系列课程、4 周思维工具课程、1 门「结构化思维」、基础阅读训练，以及真实目标「交付 LightTick Phase 1」。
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

const LEARNING_TITLE = /验收|验证|测试|冒烟|闭环|复测|受控|15分钟课|实测/;
const DUPLICATE_COURSE_TITLE = "结构化思维 · 结论与依据";
const READING_TITLE = /^(阅读验收|闭环文章|冒烟文章|候选\s*[0-9]|整理验收|最近科技热门|导读重测|验收导读|验收文章|后加的文章|只有摘要的文章|边界-|抓正文验收|薄页面验收|内网验收|科技爱好者周刊（第 316 期）：真实抓取验证|Effective Go（真实抓取验证）)/;
const GOAL_TITLE = /验收|验证|测试|冒烟|闭环|步骤|教练|节奏|成长|缺陷|复盘|^浏览器个人模型规划 \d{8,}/;
const NOTE_TEXT = /验收|测试|闭环|接续浏览器/;
const REFLECTION_TEXT = /验收|测试|闭环/;
const WORK_TEXT = /验收|验证|测试|冒烟|闭环|超时修复|受控|复测|实测|AI 课程/;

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
  const routes = (await db.query(
    `SELECT id, payload->'brief'->>'title' AS title, payload->'brief'->>'goal' AS goal
       FROM zook_lighttick_learning_routes WHERE user_id = 'user_alice' ORDER BY id`,
  )).rows;
  const testRoutes = routes.filter((row) => LEARNING_TITLE.test(`${row.title ?? ""} ${row.goal ?? ""}`));
  const duplicates = routes.filter((row) => row.title === DUPLICATE_COURSE_TITLE);
  if (duplicates.length > 1) testRoutes.push(...duplicates.slice(1));
  const routeIds = [...new Set(testRoutes.map((row) => row.id))];

  const collections = (await db.query(
    `SELECT c.id, c.title, count(l.id)::int AS lessons
       FROM zook_lighttick_learning_collections c
       LEFT JOIN zook_lighttick_native_lessons l
         ON l.app_id = c.app_id AND l.user_id = c.user_id AND l.collection_id = c.id
      WHERE c.user_id = 'user_alice'
        AND (c.id = ANY($1::text[])
          OR (NOT EXISTS (
            SELECT 1 FROM zook_lighttick_learning_routes r
             WHERE r.app_id = c.app_id AND r.user_id = c.user_id AND r.id = c.id)
          AND c.title ~ $2))
      GROUP BY c.id, c.title
      ORDER BY c.title`,
    [routeIds, LEARNING_TITLE.source],
  )).rows;
  const lessons = collections.length
    ? (await db.query(
        `SELECT id, collection_id, title, published_version
           FROM zook_lighttick_native_lessons
          WHERE user_id = 'user_alice' AND collection_id = ANY($1::text[])`,
        [collections.map((row) => row.id)],
      )).rows
    : [];

  const goals = (await db.query(
    `SELECT id, title FROM zook_lighttick_goals WHERE user_id = 'user_alice' ORDER BY id`,
  )).rows.filter((row) => GOAL_TITLE.test(row.title ?? ""));
  const goalIds = goals.map((row) => row.id);

  const notes = (await db.query(
    `SELECT revision, notes FROM zook_lighttick_study_notes WHERE user_id = 'user_alice'`,
  )).rows.filter((row) => NOTE_TEXT.test(row.notes ?? ""));

  const reflections = (await db.query(
    `SELECT id, content, goal_id FROM zook_lighttick_reflections WHERE user_id = 'user_alice'`,
  )).rows.filter((row) => REFLECTION_TEXT.test(row.content ?? "") || goalIds.includes(row.goal_id));

  const reading = await readingArticles();
  const articles = reading.items.filter((item) => READING_TITLE.test(item.title));
  const work = (await db.query(
    `SELECT id, payload->>'kind' AS kind FROM zook_lighttick_learning_work
      WHERE user_id = 'user_alice' AND payload::text ~ $1`,
    [WORK_TEXT.source],
  )).rows;

  const manifest = {
    generated_at: new Date().toISOString(),
    apply,
    learning: { routes: testRoutes.map(({ id, title }) => ({ id, title })), collections, lessons },
    goals: goals.map(({ id, title }) => ({ id, title })),
    notes: notes.map(({ revision }) => ({ revision })),
    reflections: reflections.map(({ id, content }) => ({ id, content: content?.slice(0, 80) })),
    work: work.map(({ id, kind }) => ({ id, kind })),
    reading: { total: reading.items.length, matched: articles.length, articles: articles.map(({ id, title, url }) => ({ id, title, url })) },
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  log("manifest", {
    path: manifestPath,
    learning_routes: routeIds.length,
    learning_collections: collections.length,
    learning_lessons: lessons.length,
    goals: goals.length,
    notes: notes.length,
    reflections: reflections.length,
    work: work.length,
    reading_matched: articles.length,
    reading_total: reading.items.length,
  });

  if (!apply) {
    log("dry-run", { hint: "加 --apply 才会删除；清单已写入文件" });
  } else {
    await db.query("BEGIN");
    try {
      if (routeIds.length) {
        for (const table of [
          "zook_lighttick_learning_route_lessons",
          "zook_lighttick_learning_route_versions",
        ]) {
          const removed = await db.query(`DELETE FROM ${table} WHERE route_id = ANY($1::text[])`, [routeIds]);
          if (removed.rowCount) log("deleted", { table, rows: removed.rowCount });
        }
        const removedRoutes = await db.query("DELETE FROM zook_lighttick_learning_routes WHERE id = ANY($1::text[])", [routeIds]);
        log("deleted", { table: "zook_lighttick_learning_routes", rows: removedRoutes.rowCount });
      }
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
      if (collections.length) {
        const removedCollections = await db.query("DELETE FROM zook_lighttick_learning_collections WHERE id = ANY($1::text[])", [collections.map((row) => row.id)]);
        log("deleted", { table: "zook_lighttick_learning_collections", rows: removedCollections.rowCount });
      }
      if (goalIds.length) {
        for (const table of [
          "zook_lighttick_chat_messages",
          "zook_lighttick_dna_insights",
          "zook_lighttick_goal_contexts",
          "zook_lighttick_milestones",
          "zook_lighttick_outcome_evidence",
          "zook_lighttick_plan_cycles",
          "zook_lighttick_planning_sessions",
          "zook_lighttick_reflections",
          "zook_lighttick_reviews",
          "zook_lighttick_tasks",
        ]) {
          const removed = await db.query(`DELETE FROM ${table} WHERE goal_id = ANY($1::text[])`, [goalIds]);
          if (removed.rowCount) log("deleted", { table, rows: removed.rowCount });
        }
        const removedGoals = await db.query("DELETE FROM zook_lighttick_goals WHERE id = ANY($1::text[])", [goalIds]);
        log("deleted", { table: "zook_lighttick_goals", rows: removedGoals.rowCount });
      }
      if (notes.length) {
        const removedNotes = await db.query(
          "DELETE FROM zook_lighttick_study_notes WHERE user_id = 'user_alice' AND notes ~ $1",
          [NOTE_TEXT.source],
        );
        log("deleted", { table: "zook_lighttick_study_notes", rows: removedNotes.rowCount });
      }
      if (reflections.length) {
        const removedReflections = await db.query(
          "DELETE FROM zook_lighttick_reflections WHERE user_id = 'user_alice' AND (content ~ $1)",
          [REFLECTION_TEXT.source],
        );
        log("deleted", { table: "zook_lighttick_reflections", rows: removedReflections.rowCount });
      }
      if (work.length) {
        const removedWork = await db.query(
          "DELETE FROM zook_lighttick_learning_work WHERE user_id = 'user_alice' AND payload::text ~ $1",
          [WORK_TEXT.source],
        );
        log("deleted", { table: "zook_lighttick_learning_work", rows: removedWork.rowCount });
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
