import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";

/**
 * 课内家教 answer_quote 拒收路径 API 级验收（tutor 5.2 阻断项复核）。
 *
 * 背景：`feedback` 动作的 `answer_quote` 精确子串约束此前只走过静态校验路径
 * （validateTutorTurn 单测），没有用真实答案跑过「反馈引用了作答里不存在的句子」。
 * 本脚本补上这条端到端路径，用真实保存的作答正文 + 注入式模型输出验证服务端拒收。
 *
 * 覆盖：
 *   1. 建课 → 发布第 1 课 → 真实保存作答（走 Web 同款 /private save 链路）
 *   2. 正对照：正常反馈 turn 成功，且 answer_quote 必须是作答正文的精确子串
 *   3. 负对照：作答修订含「模拟引用不存在的句子」标记 → mock 返回不在作答里的引用
 *      → 工作必须 failed（LEARNING_OUTPUT_INVALID）、output 为 null、
 *        不得落成可用的 feedback turn、不得改动完成状态
 *
 * 依赖：API（3100）+ worker（消费 lighttick.learning.work）+ scripts/lighttick-llm-mock.mjs（8091）。
 * 模型必须走平台链路（脚本会把账号从 personal 纠正到 platform 并留痕，
 * 与 lighttick-learning-work-acceptance.mjs 同口径）。
 *
 * 环境变量：LIGHTTICK_DEV_BASE_URL / LIGHTTICK_DEV_ACCOUNT / LIGHTTICK_DEV_PASSWORD
 *          LIGHTTICK_TUTOR_ANSWER_QUOTE_EVIDENCE（可选，证据 JSON 输出路径）
 *          LIGHTTICK_LEARNING_POLL_ATTEMPTS（默认 60）
 */

const baseUrl = (process.env.LIGHTTICK_DEV_BASE_URL ?? "http://127.0.0.1:3100").replace(/\/$/, "");
const account = process.env.LIGHTTICK_DEV_ACCOUNT ?? "alice@example.com";
const password = process.env.LIGHTTICK_DEV_PASSWORD ?? "Password1234";
const evidencePath = process.env.LIGHTTICK_TUTOR_ANSWER_QUOTE_EVIDENCE ?? "";
const pollAttempts = Number(process.env.LIGHTTICK_LEARNING_POLL_ATTEMPTS ?? 60);
const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
const routeId = `plan-answer-quote-${runId}`;
const operation = (name) => `tutor-answer-quote-${name}-${runId}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const evidence = { started_at: new Date().toISOString(), base_url: baseUrl, account, route_id: routeId, steps: [] };
function record(step, detail = {}) {
  evidence.steps.push({ step, at: new Date().toISOString(), ...detail });
  console.log(`${step}: ${JSON.stringify(detail)}`);
}

async function request(label, path, { method = "GET", token, body, idempotencyKey, expected = [200] } = {}) {
  const headers = {
    accept: "application/json",
    "x-app-id": "lighttick",
    "x-client-platform": "web",
    "x-lighttick-task-schema": "2",
    "x-grow-action-schema": "2",
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!expected.includes(response.status)) {
    record(`${label} FAILED`, { status: response.status, code: payload.code, message: payload.message });
    throw new Error(`${label} failed: HTTP ${response.status} ${payload.code ?? "UNKNOWN"} ${payload.message ?? ""}`.trim());
  }
  record(label, { status: response.status, code: payload.code ?? "OK" });
  return { status: response.status, data: payload.data, code: payload.code, message: payload.message };
}

async function pollWork(token, id, label) {
  let work = { id, status: "queued" };
  for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
    if (["succeeded", "failed", "cancelled"].includes(work.status)) break;
    await sleep(1500);
    work = (await request(label, `/api/v1/lighttick/learning/work/${id}`, { token })).data;
  }
  assert.ok(
    ["succeeded", "failed", "cancelled"].includes(work.status),
    `learning work 必须在 ${pollAttempts} 轮内到达终态，实际停在 ${work.status}`,
  );
  return work;
}

const login = await request("login", "/api/v1/auth/login", {
  method: "POST",
  body: { appId: "lighttick", account, password, clientType: "app" },
});
const token = login.data?.accessToken;
assert.equal(typeof token, "string", "login must return an access token");

// 服务端生成链路必须走平台模型（本地由 8091 mock 承接），否则 tutor turn 会转
// 本地生成，注入标记不会进入模型输入。与 learning-work-acceptance 同口径纠正并留痕。
const modelSettings = (await request("model settings", "/api/v1/lighttick/ai/model-settings", { token })).data;
if (modelSettings.mode !== "platform") {
  await request("model settings platform", "/api/v1/lighttick/ai/model-settings", {
    method: "PUT",
    token,
    idempotencyKey: operation("model-platform"),
    body: { base_revision: modelSettings.revision, mode: "platform", base_url: null, model_name: null, api_key: null },
  });
  record("model mode switched to platform", { from: modelSettings.mode, revision: modelSettings.revision });
}

// 学习授权 + 私有作答（feedback 需要真实保存的答案）
const authority = (await request("learning authority", "/api/v1/lighttick/learning/authority", { token })).data;
assert.equal(authority.phase, "zook", "学习能力必须处于 zook 阶段");
if (!authority.reading_enabled || !authority.private_enabled) {
  await request("learning consent", "/api/v1/lighttick/learning/consent", {
    method: "POST",
    token,
    idempotencyKey: operation("consent"),
    body: {
      base_revision: authority.revision,
      reading_enabled: true,
      private_enabled: true,
    },
  });
}

// 建课：大纲 → 采纳 → 发布
const brief = {
  title: `answer_quote 验收课 ${runId}`,
  goal: "验证 tutor feedback 的 answer_quote 引用拒收路径",
  level: "零基础",
  minutes: 30,
  pacing: "weekly",
  weeks: 1,
  sessions: 2,
};
const draftWork = (
  await request("create route draft", "/api/v1/lighttick/learning/work", {
    method: "POST",
    token,
    idempotencyKey: operation("route-draft"),
    expected: [200, 201, 202],
    body: { kind: "route_draft", route_id: routeId, base_revision: 0, brief },
  })
).data;
const draftDone = await pollWork(token, draftWork.id, "poll route draft");
assert.equal(draftDone.status, "succeeded", `大纲生成应成功，实际 ${draftDone.status} ${draftDone.error_code ?? ""}`);
const adopted = (
  await request("adopt route draft", `/api/v1/lighttick/learning/work/${draftWork.id}/adopt`, {
    method: "POST",
    token,
    idempotencyKey: operation("adopt-route"),
    body: { base_revision: draftDone.revision, base_route_revision: 0, expected_digest: draftDone.output_digest },
  })
).data;
const published = (
  await request("publish route", `/api/v1/lighttick/learning/routes/${routeId}/publish`, {
    method: "POST",
    token,
    idempotencyKey: operation("publish-route"),
    body: { base_revision: adopted.result.revision },
  })
).data;

// 第 1 课正文 → 采纳（发布）
const lessonWork = (
  await request("create lesson draft", "/api/v1/lighttick/learning/work", {
    method: "POST",
    token,
    idempotencyKey: operation("lesson-draft"),
    expected: [200, 201, 202],
    body: {
      kind: "lesson_draft",
      route_id: routeId,
      base_revision: published.revision,
      number: 1,
      tutor_topic: "structured-thinking-v1",
    },
  })
).data;
const lessonDone = await pollWork(token, lessonWork.id, "poll lesson draft");
assert.equal(lessonDone.status, "succeeded", `课时生成应成功，实际 ${lessonDone.status} ${lessonDone.error_code ?? ""}`);
const lessonAdopted = (
  await request("adopt lesson draft", `/api/v1/lighttick/learning/work/${lessonWork.id}/adopt`, {
    method: "POST",
    token,
    idempotencyKey: operation("adopt-lesson"),
    body: { base_revision: lessonDone.revision, base_route_revision: published.revision, expected_digest: lessonDone.output_digest },
  })
).data;
const lessonId = lessonAdopted.result.id;
const version = lessonAdopted.result.content_version;

// 课节发布信息：tutor 的 concept / question 是 feedback turn 的必填定位
const publication = (await request("lesson publication", `/api/v1/lighttick/learning/lessons/${lessonId}`, { token })).data;
assert.ok(publication?.published_version, "课节必须已有发布版本");
const concept = publication.tutor?.concept;
const question = publication.tutor?.question;
assert.ok(concept?.id && question?.id, "课节必须带 tutor 的 concept/question");
const turnPath = `/api/v1/lighttick/learning/lessons/${lessonId}/tutor-work`;
const privatePath = `/api/v1/lighttick/learning/lessons/${lessonId}/private`;
const privateState = async () =>
  (await request("private state", `${privatePath}?content_version=${version}`, { token })).data;
const listTurns = async () =>
  (await request("list turns", `${turnPath}?content_version=${version}`, { token })).data.turns;

const turnRequest = (attributes) => ({
  content_version: version,
  action: "feedback",
  consent: true,
  concept_id: concept.id,
  question_id: question.id,
  ...attributes,
});

// 1. 真实保存作答 A1（不含注入标记）
const ANSWER_1 = "结论：这批反馈尚未全部核实，完整判断需等数据补齐。依据一：12 条中已有 9 条核实。依据二：仍有 3 条缺数据。";
async function saveAnswer(answer, note, key) {
  const current = await privateState();
  await request("save answer", privatePath, {
    method: "POST",
    token,
    idempotencyKey: operation(key),
    body: {
      action: "save",
      content_version: version,
      draft_version: version,
      base_revision: current.notes_revision,
      notes: note,
      answers: [{ id: question.id, prompt: question.prompt, answer }],
    },
  });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const state = await privateState();
    const saved = state.answers.find((entry) => entry.id === question.id);
    if (saved?.answer === answer && state.notes_revision !== current.notes_revision) return state;
    await sleep(300);
  }
  assert.fail("保存的作答未在限期内生效");
}
const state1 = await saveAnswer(ANSWER_1, "answer_quote 验收：真实作答第一版。", `save-1-${runId}`);
record("answer saved", { answer_revision: state1.notes_revision, chars: ANSWER_1.length });

// 2. 正对照：正常反馈成功，且 answer_quote 必须是作答正文的精确子串
const positive = (
  await request("positive feedback", turnPath, {
    method: "POST",
    token,
    idempotencyKey: operation("feedback-ok"),
    expected: [200, 201, 202],
    body: turnRequest({ answer_revision: state1.notes_revision }),
  })
).data;
const positiveDone = await pollWork(token, positive.id, "poll positive feedback");
assert.equal(positiveDone.status, "succeeded", `正对照反馈应成功，实际 ${positiveDone.status} ${positiveDone.error_code ?? ""}`);
assert.ok(
  ["supported", "needs_revision", "uncertain"].includes(positiveDone.output?.verdict),
  "feedback 的 verdict 必须在反馈取值内",
);
assert.ok(positiveDone.output.answer_quote, "feedback 必须带 answer_quote");
assert.ok(
  ANSWER_1.includes(positiveDone.output.answer_quote),
  `answer_quote 必须是作答正文的精确子串，实际：${positiveDone.output.answer_quote}`,
);
record("positive feedback verified", {
  work_id: positive.id,
  verdict: positiveDone.output.verdict,
  answer_quote: positiveDone.output.answer_quote,
});

// 3. 负对照：作答修订含注入标记 → 模型返回不在作答里的引用 → 服务端必须拒收
const ANSWER_2 = `${ANSWER_1}（修订）模拟引用不存在的句子用于验收拒收路径。`;
const state2 = await saveAnswer(ANSWER_2, "answer_quote 验收：修订作答，触发引用不存在句。", `save-2-${runId}`);
const turnsBefore = await listTurns();
const negative = (
  await request("negative feedback", turnPath, {
    method: "POST",
    token,
    idempotencyKey: operation("feedback-bad-quote"),
    expected: [200, 201, 202],
    body: turnRequest({ answer_revision: state2.notes_revision, message: "模拟引用不存在的句子" }),
  })
).data;
const negativeDone = await pollWork(token, negative.id, "poll negative feedback");
assert.equal(negativeDone.status, "failed", `引用不存在句的反馈必须失败，实际 ${negativeDone.status}`);
assert.equal(negativeDone.error_code, "LEARNING_OUTPUT_INVALID", `拒收错误码应为 LEARNING_OUTPUT_INVALID，实际 ${negativeDone.error_code}`);
assert.equal(negativeDone.output, null, "被拒收的反馈不得带输出");
record("negative feedback rejected", {
  work_id: negative.id,
  status: negativeDone.status,
  error_code: negativeDone.error_code,
});

// 4. 拒收不得落成可用的 feedback turn，也不得改动完成状态
const turnsAfter = await listTurns();
const usableAfter = turnsAfter.filter(
  (turn) => turn.action === "feedback" && turn.answer_revision === state2.notes_revision && turn.work?.output,
);
assert.equal(usableAfter.length, 0, "被拒收的反馈不得落成可用的 feedback turn");
assert.equal(
  turnsAfter.filter((turn) => turn.action === "feedback" && turn.work?.output).length,
  turnsBefore.filter((turn) => turn.action === "feedback" && turn.work?.output).length,
  "拒收前后可用 feedback turn 数量必须一致",
);
const stateAfter = await privateState();
assert.equal(stateAfter.completed, false, "拒收不得改动完成状态");
assert.equal(
  stateAfter.answers.find((entry) => entry.id === question.id)?.answer,
  ANSWER_2,
  "拒收不得回写或丢失已保存的作答",
);
record("no usable turn persisted", {
  feedback_turns_with_output: turnsAfter.filter((turn) => turn.action === "feedback" && turn.work?.output).length,
  completed: stateAfter.completed,
});

evidence.finished_at = new Date().toISOString();
evidence.result = "pass";
if (evidencePath) writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
console.log("tutor answer_quote acceptance: PASS");
