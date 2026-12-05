// Loopback-only three-client acceptance. All product state uses the actual PostgreSQL repository.
import http from "node:http";
import { Pool } from "pg";
import { buildDefaultSeed } from "../src/infrastructure/database/prisma/default-seed.ts";
import { PostgresLightTickRepository } from "../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";
import { runPostgresMigrations } from "../src/infrastructure/database/postgres/migrate.ts";
import { LightTickWorker } from "../src/modules/lighttick/lighttick-worker.ts";
import { LightTickAiRunner } from "../src/modules/lighttick/ai/lighttick-ai-runner.ts";
import { horizonFocusDates } from "../src/modules/lighttick/planning/planning-horizon.ts";
import { createApplication } from "../test/support/create-test-application.ts";

const url = new URL(process.env.LIGHTTICK_TEST_DATABASE_URL ?? "");
if (url.hostname !== "127.0.0.1" || url.port !== "55447" || url.pathname !== "/lighttick_rolling_qa")
  throw new Error("Requires the disposable lighttick_rolling_qa database on loopback:55447.");
await runPostgresMigrations({ connectionString: url.toString(), log: () => {} });
const repository = new PostgresLightTickRepository(new Pool({ connectionString: url.toString() }));
const seed = buildDefaultSeed(undefined, { includeLightTick: true });
const owner = { appId: "lighttick" as const, userId: "user_alice" };
const reader = { ...owner, userId: "user_bob" };
const casesEnabled = process.env.LIGHTTICK_CASE_ACCEPTANCE === "1";
seed.appUsers.push({ id: "rolling-qa", ...owner, status: "ACTIVE", accountRegion: "GLOBAL", joinedAt: new Date().toISOString() });
if (casesEnabled) seed.appUsers.push({ id: "cases-qa", ...reader, status: "ACTIVE", accountRegion: "GLOBAL", joinedAt: new Date().toISOString() });
const delivery = seed.appConfigs.find(row => row.appId === owner.appId && row.configKey === "admin.delivery_config")!;
const configuration = JSON.parse(delivery.configValue);
configuration.settings.runtimeScope = "full";
if (casesEnabled) configuration.settings.casePilotAuthors = [owner.userId];
configuration.enabled = true;
configuration.minimumClientVersions = { ios: "0.1.0", android: "0.1.0" };
configuration.featureFlags = { aiPlanning: true, conversationalPlanning: true };
delivery.configValue = JSON.stringify(configuration);
const runtime = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: repository,
  adminBasicAuth: casesEnabled ? { username: "admin", password: "AdminPass123!" } : undefined,
  adminSensitiveOperation: casesEnabled ? { secondaryPassword: "701234" } : undefined });
const lighttick = runtime.services.lighttickRuntime;
lighttick.planningEnabled = true;
await runtime.database.upsertAppConfig(delivery);
const runner = new LightTickAiRunner(repository, { complete: async (input) => {
  const user = input.messages[1]!.content as string;
  const context = JSON.parse(user.slice(user.lastIndexOf("INPUT_JSON=") + "INPUT_JSON=".length));
  const task = { title: "记录模型调用结果", estimated_minutes: 15, steps: ["运行一次请求"], completion_criteria: "保存一份输出" };
  const horizon = context.planning_horizon;
  const tasks = context.context.objective?.value === "计划局部重排验收" ? [
    { ...task, title: "调整这项行动" }, { ...task, title: "保留这项行动" },
  ] : [task];
  const output = context.routine_rule ? {
    routine_templates: context.routine_rule.weekdays.map((weekday: number) => ({
      weekday, title: "力量与快走打卡", steps: ["热身后快走", "记录实际用时"], completion_criteria: "保存一次训练记录",
    })),
  } : {
    tasks: tasks.map(item => ({ ...item, scheduled_for: context.context.period_start.value })),
    ...(horizon && { framework: { rationale: "先运行原型，再建立评测。",
      stages: [{ title: "完成 AI 工程原型", outcome_criteria: "演示从调用到评测的流程", starts_on: horizon.starts_on, ends_on: horizon.ends_on }],
      monthly_focus: horizonFocusDates(horizon).map(starts_on => ({ starts_on, focus: "推进 AI 工程练习" })),
    } }),
  };
  return { provider: "acceptance-fake", providerModel: "fake", text: JSON.stringify(output), finishReason: "stop" };
} });
const worker = new LightTickWorker(runner);
if (casesEnabled && !await repository.getLearningAuthority(reader)) {
  await repository.saveLearningAuthority({ ...reader, module: "learning", phase: "zook", epoch: 1, revision: 1,
    readingEnabled: true, privateEnabled: true, manifestHash: null, sourceBinding: null, updatedAt: new Date().toISOString() }, 0);
}
let draining = false;
setInterval(async () => {
  if (draining) return;
  draining = true;
  try { await runtime.queue.processDueJobs(job => worker.process(job)); }
  catch (error) { process.stderr.write(String(error) + "\n"); }
  finally { draining = false; }
}, 250);

http.createServer(async (request, response) => {
  try {
    const target = new URL(request.url ?? "/", "http://127.0.0.1:3124");
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Cache-Control", "no-store");
    if (target.pathname === "/__reset" && request.method === "POST") {
      await repository.deleteOwnerData(owner);
      response.end("{}");
      return;
    }
    if (target.pathname === "/__tasks") {
      const items = (await repository.listTasks(owner)).map(({ id, title, status, scheduledFor, version }) =>
        ({ id, title, status, scheduled_for: scheduledFor, version }));
      response.end(JSON.stringify({ items }));
      return;
    }
    if (casesEnabled && target.pathname === "/__case-course" && request.method === "POST") {
      const id = "plan-case-acceptance-" + crypto.randomUUID();
      const now = new Date().toISOString();
      const version = "c".repeat(64);
      const brief = { title: "结构化练习", goal: "写出一份提纲", level: "入门", pacing: "self_paced" as const, minutes: 15, lesson_count: 2 };
      const document = { prerequisites: "", stages: [{ title: "动手练习", goal: "完善提纲" }], lessons: [1, 2].map(number => ({
        number, topic: "练习 " + number, goal: "写出提纲", exercise: "整理三条证据", assessment: "检查内容和证据对应", minutes: 15,
        stage: 1, kind: "lesson" as const, requires: [],
      })) };
      await repository.transaction(owner, async () => {
        await repository.learningRoutes.saveLearningRoute({ ...owner, id, brief, document, updatedAt: now, revision: 1, publishedVersion: 1, status: "active" }, 0);
        await repository.learningRoutes.insertLearningRouteVersion({ ...owner, routeId: id, brief, document, createdAt: now, version: 1, digest: version });
        await repository.saveLearningCollection({ ...owner, id, moduleId: null, title: brief.title, description: "", revision: 1, archived: false, updatedAt: now }, 0);
        for (const number of [1, 2]) {
          const lessonId = id + "-" + number;
          await repository.saveNativeLesson({ ...owner, id: lessonId, moduleId: null, collectionId: id, number, title: "练习 " + number,
            revision: 1, publishedVersion: version, archived: false, updatedAt: now }, 0);
          await repository.insertLessonPublication({ ...owner, lessonId, contentVersion: version, content: "公开课文 " + number,
            references: "", sourceUrl: "", createdAt: now });
          await repository.learningRoutes.insertRouteLessonLink({ ...owner, routeId: id, number, lessonId, routeVersion: 1, firstContentVersion: version });
        }
      });
      response.end(JSON.stringify({ id }));
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const headers = { ...request.headers };
    const result = await runtime.app.handle({
      method: request.method as "GET", path: target.pathname, query: Object.fromEntries(target.searchParams),
      headers: headers as Record<string, string>, body: body ? JSON.parse(body) : undefined,
    });
    for (const [name, value] of Object.entries(result.headers ?? {})) response.setHeader(name, value);
    response.writeHead(result.statusCode);
    response.end(JSON.stringify(result.body));
  } catch (error) {
    process.stderr.write(String(error) + "\n");
    response.writeHead(500);
    response.end(JSON.stringify({ code: "TEST_SERVER_FAILURE" }));
  }
}).listen(3124, "127.0.0.1", () => process.stdout.write("Rolling planning acceptance on 3124\n"));
