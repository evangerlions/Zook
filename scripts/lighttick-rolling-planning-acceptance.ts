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
seed.appUsers.push({ id: "rolling-qa", ...owner, status: "ACTIVE", accountRegion: "GLOBAL", joinedAt: new Date().toISOString() });
const delivery = seed.appConfigs.find(row => row.appId === owner.appId && row.configKey === "admin.delivery_config")!;
const configuration = JSON.parse(delivery.configValue);
configuration.settings.runtimeScope = "full";
configuration.enabled = true;
configuration.minimumClientVersions = { ios: "0.1.0", android: "0.1.0" };
configuration.featureFlags = { aiPlanning: true, conversationalPlanning: true };
delivery.configValue = JSON.stringify(configuration);
const runtime = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: repository });
const lighttick = runtime.services.lighttickRuntime;
lighttick.planningEnabled = true;
await runtime.database.upsertAppConfig(delivery);
const runner = new LightTickAiRunner(repository, { complete: async (input) => {
  const user = input.messages[1]!.content as string;
  const context = JSON.parse(user.slice(user.lastIndexOf("INPUT_JSON=") + "INPUT_JSON=".length));
  const task = { title: "记录模型调用结果", estimated_minutes: 15, steps: ["运行一次请求"], completion_criteria: "保存一份输出" };
  const horizon = context.planning_horizon;
  const output = context.routine_rule ? {
    routine_templates: context.routine_rule.weekdays.map((weekday: number) => ({
      weekday, title: "力量与快走打卡", steps: ["热身后快走", "记录实际用时"], completion_criteria: "保存一次训练记录",
    })),
  } : {
    tasks: [{ ...task, scheduled_for: context.context.period_start.value }],
    ...(horizon && { framework: { rationale: "先运行原型，再建立评测。",
      stages: [{ title: "完成 AI 工程原型", outcome_criteria: "演示从调用到评测的流程", starts_on: horizon.starts_on, ends_on: horizon.ends_on }],
      monthly_focus: horizonFocusDates(horizon).map(starts_on => ({ starts_on, focus: "推进 AI 工程练习" })),
    } }),
  };
  return { provider: "acceptance-fake", providerModel: "fake", text: JSON.stringify(output), finishReason: "stop" };
} });
const worker = new LightTickWorker(runner);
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
