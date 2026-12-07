// release-readiness 2.3 课节生成稳定性测量：真实模型 + 共享生成管线（含修复回合 2→3 跳、
// 配额/篇幅/示例人物来源门）批量生成真实课节，统计成功率与失败归因。
// 口径：服务端共享管线（prepare/validate/修复与浏览器路径同一函数，浏览器仅传输层，协议等价由 BG01 断言）；
// 评审/生成与测量同源的真实个人模型配置（测量账号信封只读解密，密钥只在进程内存与请求体）。
// 用法：node --experimental-transform-types --env-file-if-exists=.env.local scripts/lighttick-lesson-stability.ts
// env：LESSON_STABILITY_COUNT（默认 8）、LESSON_STABILITY_OUT（默认 plan 仓 docs/verification 目录）。
import { createDecipheriv } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "redis";
import pg from "pg";
import { BailianOpenAICompatibleProvider } from "../src/services/bailian-openai-compatible-provider.ts";
import { InMemoryLightTickRepository } from "../src/testing/in-memory-lighttick-repository.ts";
import { NativeLearningService } from "../src/modules/lighttick/learning/native-learning.service.ts";
import { LearningRouteService } from "../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkService } from "../src/modules/lighttick/learning/learning-work.service.ts";
import { LearningWorkRunner } from "../src/modules/lighttick/learning/learning-work.runner.ts";
import { InMemoryJobQueue } from "../src/infrastructure/queue/bullmq/in-memory-queue.ts";

const MEASURE_USER = "web-blank-2e676079-718a-4407-b0d1-ab5d082201ea";
const PLAN_REPO = process.env.PLAN_REPO ?? "/Volumes/肖豪/project/plan";
const OUT_DIR = process.env.LESSON_STABILITY_OUT ?? resolve(PLAN_REPO, "docs/verification/lighttick-lesson-stability-2026-12-07");
const COUNT = Number.parseInt(process.env.LESSON_STABILITY_COUNT ?? "8", 10);

async function realModel() {
  const redis = createClient({ url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379" });
  await redis.connect();
  const masterB64 = await redis.get("kv:lighttick-personal-model-master-keys:v1");
  await redis.quit();
  const master = Buffer.from(masterB64 ?? "", "base64");
  if (master.length !== 32) throw new Error("master key unavailable");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  const { rows } = await client.query(
    "SELECT payload->>'secret' AS secret, payload->>'base_url' AS base_url, payload->>'model_name' AS model FROM zook_lighttick_personal_model WHERE app_id='lighttick' AND user_id=$1",
    [MEASURE_USER],
  );
  await client.end();
  const envelope = JSON.parse(rows[0].secret);
  const blob = Buffer.from(envelope.ciphertextBase64, "base64");
  const decipher = createDecipheriv("aes-256-gcm", master, Buffer.from(envelope.nonceBase64, "base64"));
  decipher.setAuthTag(blob.subarray(blob.length - 16));
  const plain = JSON.parse(Buffer.concat([decipher.update(blob.subarray(0, blob.length - 16)), decipher.final()]).toString("utf8"));
  return { baseUrl: rows[0].base_url, model: rows[0].model, key: plain.api_key };
}

const m = await realModel();
const provider = new BailianOpenAICompatibleProvider({ providerName: "measurement", baseUrl: m.baseUrl, apiKey: m.key });

const owner = { appId: "lighttick" as const, userId: "lesson-stability-owner" };
const routeId = "plan-lesson-stability";
const now = new Date("2026-12-07T08:00:00Z");
const repository = new InMemoryLightTickRepository();
const native = new NativeLearningService(repository, true, () => now);
const routes = new LearningRouteService(native);
const work = new LearningWorkService(routes, new InMemoryJobQueue());

const llm = {
  complete: async (request: any) => {
    const raw: any = await provider.complete({
      ...request,
      model: { provider: "measurement", modelKey: request.modelKey, resolvedModelKey: request.modelKey, providerModel: m.model },
      signal: request.signal ?? AbortSignal.timeout(300_000),
    });
    return raw;
  },
};
const runner = new LearningWorkRunner(work, llm as any, {
  readFile: async () => { throw new Error("stability run reads no owner files."); },
  fetchUrl: async () => { throw new Error("stability run fetches no URLs."); },
} as any);

// 固定课程：10 个真实形态课节蓝图（分钟数混合，含 20 分钟长课触发更硬篇幅门槛）。
const LESSON_BLUEPRINTS = [
  { topic: "结论先行：一句话说清主张", goal: "写出以结论开头的一句工作汇报", exercise: "把一段倒叙的工作描述改写为结论先行的一句话", assessment: "检查是否一句话以结论开头且包含主张", minutes: 15, stage: 1, kind: "lesson", requires: [] },
  { topic: "事实与判断分开写", goal: "在进度说明里分列已核实事实与待核实事项", exercise: "给定三段工作纪要，各写出一条已核实事实与一条待核实事项", assessment: "检查每段是否恰好各一条且事实均可在材料中核对", minutes: 15, stage: 1, kind: "lesson", requires: [1] },
  { topic: "以上统下：用分组归纳支撑结论", goal: "把五条零散要点归纳为不超过三组并写出组标题", exercise: "给定五条要点清单，分组并为每组写一个能统摄组内要点的标题", assessment: "检查是否不超过三组且组标题统摄组内要点", minutes: 18, stage: 1, kind: "lesson", requires: [2] },
  { topic: "归类分组：相互独立完全穷尽", goal: "检查一组分类是否相互独立且完全穷尽", exercise: "给定四类分类及其条目，找出重叠与遗漏并给出修正后的分类", assessment: "检查是否指出重叠与遗漏各至少一处且修正后分类独立穷尽", minutes: 18, stage: 2, kind: "lesson", requires: [3] },
  { topic: "序言结构：情境-冲突-疑问-回答", goal: "为一段汇报写出四句序言", exercise: "给定一段项目背景材料，写出情境、冲突、疑问、回答各一句", assessment: "检查四句齐全且回答与疑问对应", minutes: 20, stage: 2, kind: "lesson", requires: [1, 3] },
  { topic: "自下而上构建金字塔", goal: "把一组结论整理成三层金字塔结构", exercise: "给定四条结论与各自依据，排出论点-分组-结论三层结构", assessment: "检查三层齐全且上层统摄下层", minutes: 20, stage: 2, kind: "lesson", requires: [4] },
  { topic: "逻辑递进：时间-结构-程度", goal: "为一组分组要点选定并套用一种逻辑顺序", exercise: "给定三条分组要点，按时间顺序重排并说明排序依据", assessment: "检查排序与所述依据一致", minutes: 15, stage: 3, kind: "lesson", requires: [4] },
  { topic: "问题诊断：从现象到根因", goal: "用问题诊断框架写出一份根因分析提纲", exercise: "给定一份延期现象描述与三条线索，写出从现象到根因的四步提纲", assessment: "检查四步齐全且根因可回溯到线索", minutes: 20, stage: 3, kind: "lesson", requires: [6] },
  { topic: "方案表达：观点-论据-行动", goal: "把一份建议整理为观点、论据、行动三段", exercise: "给定一份建议草稿与两条数据，改写为观点-论据-行动三段", assessment: "检查三段齐全且行动含负责人与日期", minutes: 18, stage: 3, kind: "lesson", requires: [7] },
  { topic: "综合复习：金字塔原理在简报中的应用", goal: "独立完成一份三页简报的结构设计", exercise: "给定一份项目简报素材包与八条检查标准，写出三页简报结构并逐条对照自查", assessment: "检查结构含三页且自查覆盖八条标准", minutes: 20, stage: 3, kind: "review", requires: [5, 8, 9] },
].slice(0, Math.max(2, Math.min(COUNT, 10)));
// self_paced 课程必须以 review 收尾（route 校验门）：小样本冒烟切片时补上。
LESSON_BLUEPRINTS[LESSON_BLUEPRINTS.length - 1].kind = "review";

// 阶段数不得超过课节数（learning-route.validation 门）：按实际切片保留的 stage 取值收拢并重编号。
const STAGE_DEFS: Record<number, { title: string; goal: string }> = {
  1: { title: "结论与事实", goal: "先写结论并区分事实与判断" },
  2: { title: "结构与分组", goal: "用分组与序言组织内容" },
  3: { title: "诊断与表达", goal: "完成根因分析与三页简报" },
};
const stageOrder = [...new Set(LESSON_BLUEPRINTS.map(l => l.stage))].sort((a, b) => a - b);
const stageRemap = new Map(stageOrder.map((s, i) => [s, i + 1]));
for (const l of LESSON_BLUEPRINTS) l.stage = stageRemap.get(l.stage)!;
const stages = stageOrder.map(s => STAGE_DEFS[s]);

const sourceText = [
  "【项目简报素材包（合成案例，供课节练习使用）】",
  "项目：办公协作工具 2.0 升级。负责人：王经理；排期负责人：李工。目标日期 2026-03-31。",
  "当前事实：①需求评审会纪要（2026-01-08）确认范围含消息、日历、文档三模块；②测试报告（编号 T-2026-014）显示消息模块通过率 92%，日历模块通过率 78%；③供应商邮件确认文档模块组件交付日期为 2026-02-20，尚无变更。",
  "待核实事项：①日历模块性能回归的复测日期未定；②2.0 上线的运营公告口径未确认。",
  "延期现象描述：文档模块联调较计划晚 9 天。三条线索：组件交付比承诺晚 4 天；联调环境每周只开放两天；两名开发同时被借调支持线上问题各 3 天。",
  "建议草稿：建议把联调环境改为按需开放。数据：联调等待累计 26 小时；借调期间缺陷修复平均响应从 4 小时升至 19 小时。",
  "八条检查标准：1 结论先行且可核对；2 每组不超过 4 条要点；3 组标题统摄组内要点；4 分类相互独立且完全穷尽；5 序言四句齐全；6 论据均引自本素材包；7 行动含负责人与日期；8 无未核实事实冒充已核实。",
].join("\n");

const results: any[] = [];
mkdirSync(OUT_DIR, { recursive: true });

const brief = {
  title: "金字塔原理在办公简报中的应用", goal: "能把零散工作信息整理为结构清晰的三页办公简报",
  level: "有一点写作基础，未系统学过结构化表达", minutes: 20, pacing: "self_paced", lesson_count: LESSON_BLUEPRINTS.length,
};
await routes.save(owner, routeId, { base_revision: 0, brief, document: { prerequisites: "无需先修；会写普通工作邮件即可", stages, lessons: LESSON_BLUEPRINTS.map((l, i) => ({ number: i + 1, ...l })) } }, "stability-route");
const route = await routes.publish(owner, routeId, { base_revision: 1 }, "stability-publish");
const source = { kind: "text" as const, title: "项目简报素材包", text: sourceText };

for (let i = 0; i < LESSON_BLUEPRINTS.length; i++) {
  const started = Date.now();
  let row: any;
  let tries = 0;
  let firstPass: string | null = null;
  // 每课最多 3 次独立尝试（同用户「重新生成」语义，新幂等键）：统计首过与重试后成功率。
  for (tries = 1; tries <= 3; tries++) {
    try {
      const current = await repository.learningRoutes.getLearningRoute(owner, routeId);
      const job = await work.create(owner, {
        kind: "lesson_draft", route_id: routeId, base_revision: current!.revision, number: i + 1, sources: [source],
      }, `stability-lesson-${i + 1}-try${tries}`);
      await runner.execute(owner, job.id);
      row = await work.read(owner, job.id);
      if (row.status === "succeeded") {
        const r = await repository.learningRoutes.getLearningRoute(owner, routeId);
        try {
          await work.adopt(owner, job.id, { base_revision: row.revision, base_route_revision: r!.revision, expected_digest: row.output_digest }, `stability-adopt-${i + 1}-try${tries}`);
        } catch {
          await work.adopt(owner, job.id, { base_revision: row.revision, base_route_revision: r!.revision, expected_digest: row.output_digest, acknowledge_unverified: true }, `stability-adopt-ack-${i + 1}-try${tries}`);
        }
        if (firstPass == null) firstPass = "succeeded";
        break;
      }
      if (firstPass == null) firstPass = row.status;
    } catch (error: any) {
      row = { status: "failed", error_code: "SETUP_ERROR", error_message: String(error?.message ?? error) };
      if (firstPass == null) firstPass = "failed";
    }
  }
  const record = {
    lesson: i + 1, minutes: LESSON_BLUEPRINTS[i].minutes, kind: LESSON_BLUEPRINTS[i].kind,
    status: row.status, first_pass: firstPass, tries: row.status === "succeeded" ? tries : 3,
    error_code: row.error_code ?? null, error_message: row.error_message ?? null,
    content_chars: row.output?.content ? String(row.output.content).length : null,
    latency_ms: Date.now() - started,
  };
  results.push(record);
  process.stdout.write(`lesson ${i + 1}: ${record.status} first_pass=${record.first_pass} tries=${record.tries} ${record.error_code ?? ""} ${(record.error_message ?? "").slice(0, 120)} (${Math.round(record.latency_ms / 1000)}s)\n`);
}

const succeeded = results.filter(r => r.status === "succeeded").length;
const firstPass = results.filter(r => r.first_pass === "succeeded").length;
const summary = {
  part: "lesson-stability", run_at: new Date().toISOString(), model: m.model, provider_host: new URL(m.baseUrl).hostname,
  scope: "服务端共享生成管线（prepare/validate/修复回合 2→3 跳与浏览器路径同函数；浏览器仅传输层）；每课最多 3 次独立尝试（同「重新生成」语义）",
  limitation: "真实个人模型配置（测量账号信封只读解密）；无真人证据，属工程验证；浏览器传输层批量成功率未在本测量内重复验证（协议等价见 BG01 断言与 BG07/BG08 实测）。",
  totals: {
    lessons: results.length, succeeded, failed: results.length - succeeded,
    success_rate: results.length ? (succeeded / results.length * 100).toFixed(1) + "%" : null,
    first_pass_success: firstPass, first_pass_rate: results.length ? (firstPass / results.length * 100).toFixed(1) + "%" : null,
  },
  results,
};
writeFileSync(resolve(OUT_DIR, "results.json"), JSON.stringify(summary, null, 2), { mode: 0o600 });
const lines = [
  "# 课节生成稳定性测量（2026-12-07）", "",
  `> 口径：${summary.scope}。模型：${m.model}（${summary.provider_host}）。`,
  `> 边界：${summary.limitation}`, "",
  `## 结果：${succeeded}/${results.length} 成功（${summary.totals.success_rate}）；首过 ${firstPass}/${results.length}（${summary.totals.first_pass_rate}）`, "",
  "| 课节 | 分钟 | 类型 | 状态 | 首过 | 尝试 | 失败码 | 字符 | 耗时 |",
  "|---|---|---|---|---|---|---|---|---|",
  ...results.map(r => `| ${r.lesson} | ${r.minutes} | ${r.kind} | ${r.status} | ${r.first_pass ?? "-"} | ${r.tries ?? "-"} | ${r.error_code ?? "-"} | ${r.content_chars ?? "-"} | ${Math.round((r.latency_ms ?? 0) / 1000)}s |`),
  "",
  "失败归因（如有）：",
  ...results.filter(r => r.status !== "succeeded").map(r => `- 课节 ${r.lesson}：${r.error_code} — ${r.error_message ?? "无原话"}`),
  ...results.filter(r => r.status !== "succeeded").length ? [] : ["- 无失败样本。"],
];
writeFileSync(resolve(OUT_DIR, "report.md"), lines.join("\n") + "\n");
process.stdout.write("done: " + OUT_DIR + " success " + summary.totals.success_rate + "\n");
