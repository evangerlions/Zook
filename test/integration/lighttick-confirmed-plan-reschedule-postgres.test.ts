import assert from "node:assert/strict";
import test, { after } from "node:test";
import { Pool } from "pg";
import { buildDefaultSeed } from "../../src/infrastructure/database/prisma/default-seed.ts";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";
import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import { LightTickPlanService } from "../../src/modules/lighttick/lighttick-plan.service.ts";
import { LightTickTodayService } from "../../src/modules/lighttick/lighttick-today.service.ts";
import { savePlannedRest } from "../../src/modules/lighttick/planning/planned-rest.ts";
import { createApplication } from "../support/create-test-application.ts";

const url = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!url) throw new Error("Use a disposable LIGHTTICK_TEST_DATABASE_URL");
await runPostgresMigrations({ connectionString: url, log: () => {} });
const pool = new Pool({ connectionString: url });
after(() => pool.end());
const repository = new PostgresLightTickRepository(pool);
const today = "2026-12-02";
const tomorrow = "2026-12-03";
const friday = "2026-12-04";
const clock = () => new Date(today + "T12:00:00Z");
const owner = { appId: "lighttick" as const, userId: "user_alice" };
await repository.deleteOwnerData(owner);
const seed = buildDefaultSeed(undefined, { includeLightTick: true });
for (const userId of [owner.userId, "user_bob"])
  seed.appUsers.push({ ...owner, id: "reschedule-" + userId, userId, status: "ACTIVE", accountRegion: "GLOBAL", joinedAt: clock().toISOString() });
const config = seed.appConfigs.find(row => row.appId === owner.appId && row.configKey === "admin.delivery_config")!;
const configValue = JSON.parse(config.configValue);
configValue.settings = { ...configValue.settings, runtimeScope: "core" };
config.configValue = JSON.stringify(configValue);
const runtime = await createApplication({ seed, lighttickEnabled: true, lighttickRepository: repository });
runtime.services.lighttickRuntime.today = new LightTickTodayService(repository, clock);
const login = async (account: string) => (await runtime.services.authService.login({ appId: owner.appId, account, password: "Password1234" })).accessToken;
const author = await login("alice@example.com");
const other = await login("bob@example.com");

async function send(method: "GET" | "POST", path: string, body?: unknown, key = crypto.randomUUID(), token = author) {
  return runtime.app.handle({ method, path: "/api/v1/lighttick/" + path, body,
    headers: { authorization: "Bearer " + token, "x-app-id": owner.appId, "x-lighttick-task-schema": "2", "idempotency-key": key } });
}

async function planFixture() {
  const goal = await new LightTickGoalService(repository, clock).create(owner, { title: "本周执行", constraints: {} });
  const service = new LightTickPlanService(repository, clock);
  const plan = await service.createProposed(owner, { goalId: goal.id, granularity: "week", periodStart: today,
    periodEnd: "2026-12-08", source: "ai",
    tasks: ["先验证", "记录结果", "原样保留"].map(title => ({ title, scheduledFor: today,
      estimatedMinutes: 10, completionCriteria: "有产出", steps: ["记录一次输出"] })),
  });
  const confirmed = await service.confirm(owner, plan.id, plan.version);
  const path = "plans/" + plan.id + "/reschedule";
  const input = (...indices: number[]) => ({ base_plan_version: confirmed.plan.version,
    moves: indices.map(index => ({ task_id: confirmed.tasks[index]!.id, base_version: confirmed.tasks[index]!.version, target_date: tomorrow })),
  });
  return { path, input, tasks: confirmed.tasks };
}

test("preview is read-only and same-key confirmation touches only the reviewed task", async () => {
  const { path, input, tasks } = await planFixture();
  const before = await Promise.all(tasks.map(task => repository.getTask(owner, task.id)));
  const choices = await send("GET", path);
  assert.equal(choices.statusCode, 200);
  assert.equal(choices.body.data.tasks.length, 3);
  assert.equal((await send("GET", path, undefined, undefined, other)).statusCode, 404);
  const body = input(0);
  const preview = await send("POST", path + "/preview", body);
  assert.equal(preview.statusCode, 200);
  assert.deepEqual(preview.body.data.moves.map(({ from_date, to_date }: { from_date: string, to_date: string }) => ({ from_date, to_date })),
    [{ from_date: today, to_date: tomorrow }]);
  assert.deepEqual(await Promise.all(tasks.map(task => repository.getTask(owner, task.id))), before);
  const confirm = { ...body, preview_revision: preview.body.data.preview_revision };
  assert.equal((await send("POST", path + "/confirm", { ...confirm, preview_revision: "0".repeat(64) })).statusCode, 409);
  const key = "confirm-reviewed-date";
  const [first, replay] = await Promise.all([
    send("POST", path + "/confirm", confirm, key), send("POST", path + "/confirm", confirm, key),
  ]);
  assert.equal(first.statusCode, 200);
  assert.deepEqual(replay.body.data, first.body.data);
  assert.equal((await send("POST", path + "/confirm", { ...confirm, moves: [{ ...body.moves[0], target_date: friday }] }, key)).statusCode, 409);
  const after = await Promise.all(tasks.map(task => repository.getTask(owner, task.id)));
  assert.equal(after[0]?.id, before[0]?.id);
  assert.equal(after[0]?.version, before[0]!.version + 1);
  assert.equal(after[0]?.completionCriteria, before[0]?.completionCriteria);
  assert.equal(after[0]?.scheduledFor, tomorrow);
  assert.deepEqual(after.slice(1), before.slice(1));
  const day = await new LightTickTodayService(repository, clock).get(owner);
  assert.ok(day.executableTasks.some(task => task.id === tasks[2]!.id));
  assert.ok(!day.executableTasks.some(task => task.id === tasks[0]!.id));
});

test("a change in calendar or task scope invalidates the preview atomically", async () => {
  const { path, tasks, input } = await planFixture();
  const another = await planFixture();
  const before = await Promise.all(tasks.map(task => repository.getTask(owner, task.id)));
  const alien = { ...input(0), moves: another.input(0).moves };
  assert.equal((await send("POST", path + "/preview", alien)).statusCode, 409);
  assert.equal((await send("POST", path + "/preview", input(0, 0))).statusCode, 400);
  const moves = input(0, 1);
  const preview = await send("POST", path + "/preview", moves);
  assert.equal(preview.statusCode, 200);
  await repository.transaction(owner, async () => {
    await repository.lockPlanningOwner(owner);
    await savePlannedRest(repository, owner, clock(), { date: tomorrow, planned_rest: true, base_version: 0 });
  });
  const blocked = await send("POST", path + "/confirm", { ...moves, preview_revision: preview.body.data.preview_revision });
  assert.equal(blocked.body.code, "LIGHTTICK_PLANNED_REST_CONFLICT");
  assert.deepEqual(await Promise.all(tasks.map(task => repository.getTask(owner, task.id))), before);
});

test("a failed second write leaves the entire selection unchanged and the request retryable", async () => {
  const { path, tasks, input } = await planFixture();
  const before = await Promise.all(tasks.map(task => repository.getTask(owner, task.id)));
  const body = input(0, 1);
  body.moves.forEach(move => { move.target_date = friday; });
  const preview = await send("POST", path + "/preview", body);
  assert.equal(preview.statusCode, 200);
  const confirm = { ...body, preview_revision: preview.body.data.preview_revision };
  const key = "reschedule-atomic-write";
  const save = repository.saveTask.bind(repository);
  let writes = 0;
  repository.saveTask = async (...args) => {
    if (++writes === 2) throw new Error("Simulate failure after the first task write.");
    return save(...args);
  };
  try {
    assert.equal((await send("POST", path + "/confirm", confirm, key)).statusCode, 500);
  } finally {
    repository.saveTask = save;
  }
  assert.deepEqual(await Promise.all(tasks.map(task => repository.getTask(owner, task.id))), before);
  assert.equal((await send("POST", path + "/confirm", confirm, key)).statusCode, 200);
  assert.deepEqual((await Promise.all(tasks.map(task => repository.getTask(owner, task.id)))).map(task => task?.scheduledFor),
    [friday, friday, today]);
});
