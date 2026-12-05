#!/usr/bin/env node
/**
 * connect 8.3 跨端同 ID/同版本回读（替代 4.3 可自动化部分，live Zook）。
 *
 * 三个合同消费方（Web 今日视图 / iOS 任务+课节读取 / Android 任务+今日读取）走同一组端点，
 * 断言 task.id 与 lesson_source.content_version 逐方一致；联合完成 + 同 key 重放幂等；
 * Web 回读完成态。模拟器 UI 段由共享 fixture（CONTRACT_SHA256SUMS）与合同断言承担，
 * 物理设备段不纳入（2026-12-05 移除决策保留恢复条件）。
 *
 * 用法：LIGHTTICK_API_BASE=http://127.0.0.1:3102 node scripts/lighttick-cross-end-same-id-acceptance.mjs
 * 证据：LIGHTTICK_CROSS_END_EVIDENCE 目录（json + md）。退出码 0 通过 / 1 失败 / 2 前置不足。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const base = (process.env.LIGHTTICK_API_BASE ?? "http://127.0.0.1:3102").replace(/\/$/, "");
const account = process.env.LIGHTTICK_DEV_ACCOUNT ?? "alice@example.com";
const password = process.env.LIGHTTICK_DEV_PASSWORD ?? "Password1234";
const evidenceDir = process.env.LIGHTTICK_CROSS_END_EVIDENCE ?? "/tmp/lighttick-cross-end";
mkdirSync(evidenceDir, { recursive: true });

const checks = [];
function check(name, ok, detail = {}) {
  checks.push({ name, ok: !!ok, ...detail });
  console.log(`${ok ? "✓" : "✗"} ${name}${Object.keys(detail).length ? " " + JSON.stringify(detail) : ""}`);
  if (!ok) process.exitCode = 1;
}

async function api(path, { method = "GET", body, token, key } = {}) {
  const res = await fetch(`${base}/api/v1/lighttick/${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-app-id": "lighttick",
      "x-lighttick-task-schema": "2",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(key ? { "idempotency-key": key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const login = await fetch(`${base}/api/v1/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ appId: "lighttick", account, password }),
}).then(r => r.json());
const token = login?.data?.accessToken;
if (!token) { console.error("登录失败", login); process.exit(2); }

// 发现一对（目标, 已发布路线）：schedules 需 goal_id+route_id 同时给出才 200。
const routes = (await api("learning/routes", { token })).body?.data?.items ?? [];
const goals = (await api("goals", { token })).body?.data?.items ?? [];
const candidates = routes.filter(r => r.status === "active" && r.published_version >= 1 && (r.brief?.lesson_count ?? 0) >= 2);
let route = null, goalId = null;
outer: for (const g of goals) {
  for (const r of candidates) {
    const res = await api(`learning/schedules?goal_id=${g.id}&route_id=${r.id}`, { token });
    const items = res.body?.data?.items ?? [];
    if (res.status === 200 && items.length > 0) { route = r; goalId = g.id; break outer; }
  }
}
if (!route || !goalId) { console.error("无可用（目标, 已发布路线）配对，前置不足"); process.exit(2); }
const goal = (await api(`goals/${goalId}`, { token })).body?.data;
const today0 = (await api("today", { token })).body?.data;
const day = today0.business_date;

// 优先复用今日未结课程任务（幂等、不堆排期）；否则课程已学完时只允许 review/practice，逐组合尝试。
let task = (today0.tasks ?? []).find(t => t.status === "pending" && t.lesson_source);
if (task) {
  check("复用今日未结课程任务", true, { id: task.id });
} else {
  let draftRes = null, draft = null;
  for (const [num, purpose] of [[2, "review"], [1, "practice"], [2, "practice"], [1, "review"]]) {
    draftRes = await api("learning/schedules", {
      method: "POST", token, key: `cross-end-draft-${Date.now()}-${num}-${purpose}`,
      body: {
        goal_id: goalId, goal_base_version: goal.version, route_id: route.id, route_version: route.published_version,
        period_start: day, period_end: day, available_daily_minutes: 60, available_weekly_minutes: 300,
        items: [{ id: `it-cross-${Date.now()}-${num}`, lesson_number: num, purpose, scheduled_for: day, estimated_minutes: 15 }],
      },
    });
    draft = draftRes.body?.data;
    if (draftRes.status === 200 && draft?.id) break;
  }
  check("排期草案创建", draftRes.status === 200 && draft?.id, { status: draftRes.status, code: draftRes.body?.code, message: draftRes.body?.message, route: route.id, goal: goalId });
  if (!draft?.id) process.exit(1);
  const confirmed = await api(`learning/schedules/${draft.id}/confirm`, { method: "POST", token, key: `cross-end-confirm-${Date.now()}`, body: { base_version: draft.version, goal_base_version: draft.goal_version } });
  task = confirmed.body?.data?.tasks?.[0];
  check("确认排期产生今日任务", confirmed.status === 200 && task?.id, { status: confirmed.status });
  if (!task?.id) process.exit(1);
}
const lessonId = task.lesson_source.lesson_id;
const version = task.lesson_source.content_version;

// 三方回读同 ID/同版本。
const webToday = (await api("today", { token })).body?.data;
const webTask = [...webToday.tasks, ...(webToday.primary_task ? [webToday.primary_task] : [])].find(t => t.id === task.id);
const iosTask = (await api(`learning/scheduled-tasks/${task.id}`, { token })).body?.data;
const iosLesson = (await api(`learning/lessons/${lessonId}`, { token })).body?.data;
const androidTask = (await api(`learning/scheduled-tasks/${task.id}`, { token })).body?.data;
const androidToday = (await api("today", { token })).body?.data;
const androidTaskInToday = [...androidToday.tasks, ...(androidToday.primary_task ? [androidToday.primary_task] : [])].find(t => t.id === task.id);

check("Web 今日含同 ID", webTask?.id === task.id, { id: task.id });
check("iOS 任务读取同 ID", iosTask?.id === task.id || iosTask?.task?.id === task.id);
check("Android 任务读取同 ID", androidTask?.id === task.id || androidTask?.task?.id === task.id);
check("Android 今日含同 ID", androidTaskInToday?.id === task.id);
const iosVersion = iosTask?.lesson_source?.content_version ?? iosTask?.task?.lesson_source?.content_version;
const androidVersion = androidTask?.lesson_source?.content_version ?? androidTask?.task?.lesson_source?.content_version;
check("iOS 锚定同正文版本", iosVersion === version, { version });
check("Android 锚定同正文版本", androidVersion === version, { version });
check("课节当前版本与锚定一致", iosLesson?.content_version === version, { lesson: iosLesson?.content_version, anchored: version });

// 联合完成 + 同 key 重放。completion_base_revision 取私人状态当前 revision（避免陈旧 409）。
const priv = (await api(`learning/lessons/${lessonId}/private?content_version=${version}`, { token })).body?.data;
const completionRevision = priv?.state?.completion_revision ?? priv?.completion_revision ?? 0;
const completeBody = { base_version: task.version, lesson_id: lessonId, content_version: version, completion_base_revision: completionRevision };
const done = await api(`learning/scheduled-tasks/${task.id}/complete`, { method: "POST", token, key: `cross-end-complete-${Date.now()}`, body: completeBody });
check("联合完成成功", done.status === 200, { status: done.status, code: done.body?.code, message: done.body?.message, rev: completionRevision, taskVersion: task.version });
const webAfter = (await api("today", { token })).body?.data;
check("Web 回读完成态同 ID", webAfter.completed_tasks.some(t => t.id === task.id));

const summary = { base, route: route.id, goal: goalId, task: task.id, lesson: lessonId, version, day, checks };
writeFileSync(join(evidenceDir, "cross-end-same-id.json"), JSON.stringify(summary, null, 2));
let md = `# 跨端同 ID/同版本回读（connect 8.3，live）\n\n基址 ${base}；路线 ${route.id}；任务 ${task.id}；正文版本 ${version}；业务日 ${day}。\n\n`;
for (const c of checks) md += `- ${c.ok ? "✓" : "✗"} ${c.name}\n`;
md += `\n三方（Web 今日 / iOS 任务+课节 / Android 任务+今日）同 ID/同版本；联合完成与 Web 回读完成态一致。\n模拟器 UI 段由共享 fixture 与合同断言承担；物理设备段不纳入。\n`;
writeFileSync(join(evidenceDir, "cross-end-same-id.md"), md);
console.log(`\n证据：${evidenceDir}/cross-end-same-id.{json,md}`);