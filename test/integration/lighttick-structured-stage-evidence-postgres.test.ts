import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { runPostgresMigrations } from "../../src/infrastructure/database/postgres/migrate.ts";
import { PostgresLightTickRepository } from "../../src/infrastructure/database/postgres/postgres-lighttick-repository.ts";
import { LightTickGoalService } from "../../src/modules/lighttick/lighttick-goal.service.ts";
import { LightTickRecordService } from "../../src/modules/lighttick/lighttick-record.service.ts";
import { GoalRoadmapService } from "../../src/modules/lighttick/planning/goal-roadmap.ts";
import { GoalStageArchiveService } from "../../src/modules/lighttick/planning/goal-stage-archive.ts";
import { saveStageOutcomeEvidence } from "../../src/modules/lighttick/planning/stage-outcome-evidence.ts";
import { readNextWeekOutcomeSource } from "../../src/modules/lighttick/planning/next-week-outcome-source.ts";

const dsn = process.env.LIGHTTICK_TEST_DATABASE_URL;
if (!dsn || !["127.0.0.1", "localhost"].includes(new URL(dsn).hostname) ||
    !new URL(dsn).pathname.startsWith("/lighttick_stage_outcome_"))
  throw Error("A disposable local LightTick stage outcome database is required.");

test("PostgreSQL pins exact source versions and leaves changed criteria and missing sources readable", async () => {
  await runPostgresMigrations({ connectionString: dsn, log: () => {} });
  const pool = new Pool({ connectionString: dsn });
  const repo = new PostgresLightTickRepository(pool);
  const reader = new PostgresLightTickRepository(pool);
  const owner = { appId: "lighttick" as const, userId: "structured-stage-" + randomUUID() };
  const clock = () => new Date("2026-12-14T05:00:00.000Z");
  const goals = new LightTickGoalService(repo, clock);
  const roadmap = new GoalRoadmapService(repo, clock);
  const archive = new GoalStageArchiveService(reader, clock);
  const records = new LightTickRecordService(repo, clock);
  try {
    const goal = await goals.create(owner, { title: "Compare a worked example", constraints: {} });
    const stage = { id: "compare-examples", title: "Work samples", outcome_criteria: "Explain two examples",
      starts_on: null, ends_on: null };
    await roadmap.update(owner, goal.id, { base_version: 0, stages: [stage] });
    const recordId = "record-comparison-source";
    for (const [base_version, raw_text] of [[0, "First sample"], [1, "Second sample"]] as const) {
      await records.mutate(owner, recordId, "save", { base_version, raw_text, record_date: "2026-12-14" }, "stage-record-" + base_version);
    }
    const read = async () => (await archive.get(owner, goal.id, stage.id)).structured_evidence;
    const criterion = (await read()).criterion_revision;
    const write = (role: "baseline" | "result", version: number, id = goal.id) => repo.transaction(owner, async () => {
      await repo.lockPlanningOwner(owner);
      return saveStageOutcomeEvidence(repo, owner, id, clock(), {
        stage_id: stage.id, occurred_on: "2026-12-14", metric: "Examples", kind: "number",
        value: { value: version, unit: "examples", comparable_condition: "Same prompt" },
        structured: { role, criterion_revision: criterion, source: { record_id: recordId, version } },
      });
    });
    const duplicate = await Promise.allSettled([write("baseline", 1), write("baseline", 1)]);
    const baseline = duplicate.find(row => row.status === "fulfilled")?.value.evidence;
    assert.ok(baseline);
    assert.equal(duplicate.filter(row => row.status === "fulfilled").length, 1);
    const result = await write("result", 2);
    let view = await read();
    assert.equal(view.attached_result_count, 1);
    assert.equal(view.items.find(item => item.role === "baseline")?.source.excerpt, "First sample");
    assert.equal(view.items.find(item => item.role === "result")?.source.excerpt, "Second sample");
    await assert.rejects(readNextWeekOutcomeSource(reader, owner, goal, { evidence_id: baseline.id }, "2026-12-14", "2026-12-14"),
      { statusCode: 404 });
    await roadmap.update(owner, goal.id, { base_version: 1, stages: [{ ...stage, title: "Renamed" }] });
    assert.equal((await read()).criterion_revision, criterion);
    await roadmap.update(owner, goal.id, { base_version: 2, stages: [{ ...stage, outcome_criteria: "Explain three examples" }] });
    view = await read();
    assert.notEqual(view.criterion_revision, criterion);
    assert.equal(view.evidence_attached, false);
    assert.equal(view.items.find(item => item.id === result.evidence.id)?.criterion_text, stage.outcome_criteria);
    await assert.rejects(write("result", 2), { statusCode: 409 });
    const changedGoal = await goals.get(owner, goal.id);
    await assert.rejects(readNextWeekOutcomeSource(reader, owner, changedGoal, { evidence_id: result.evidence.id },
      "2026-12-14", "2026-12-14"), { statusCode: 409 });
    await pool.query("DELETE FROM zook_lighttick_record_versions WHERE app_id=$1 AND user_id=$2 AND record_id=$3 AND version=1",
      [owner.appId, owner.userId, recordId]);
    const missing = (await read()).items.find(item => item.id === baseline.id)?.source;
    assert.deepEqual(missing, { record_id: recordId, version: 1, available: false });
  } finally {
    await repo.deleteOwnerData(owner);
    await pool.end();
  }
});
