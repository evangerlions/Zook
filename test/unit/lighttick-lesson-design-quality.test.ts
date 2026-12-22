import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { InMemoryJobQueue } from "../../src/infrastructure/queue/bullmq/in-memory-queue.ts";
import { LearningRouteService } from "../../src/modules/lighttick/learning/learning-route.service.ts";
import { LearningWorkRunner } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { LearningWorkService } from "../../src/modules/lighttick/learning/learning-work.service.ts";
import { NativeLearningService } from "../../src/modules/lighttick/learning/native-learning.service.ts";
import { LESSON_OUTPUT_SCHEMA } from "../../src/modules/lighttick/learning/learning-work-generation.ts";
import { validateLessonDesign } from "../../src/modules/lighttick/learning/lesson-design.validation.ts";
import { constructiveExercisePass, parseSolvability, solvabilityBody, solvabilityInput, SOLVABILITY_OUTPUT_SCHEMA } from "../../src/modules/lighttick/learning/lesson-solvability.ts";
import { lessonRollout, PREVIOUS_PROMPT_VERSION } from "../../src/modules/lighttick/learning/lesson-rollout.ts";
import { digest } from "../../src/modules/lighttick/learning/native-learning.validation.ts";
import type { LLMCompletionRequest } from "../../src/services/llm-manager-types.ts";
import { InMemoryLightTickRepository } from "../../src/testing/in-memory-lighttick-repository.ts";
import { elementGaps } from "../../src/modules/lighttick/learning/learning-work.runner.ts";
import { routeFixture } from "../support/learning-route-fixture.ts";

const owner = { appId: "lighttick" as const, userId: "lesson-quality-owner" };
const routeId = "plan-lesson-quality";
const source = { kind: "text" as const, title: "合成资料", text: "已核实事项来自可复查的记录，待核实事项尚未确认来源。" };

/** 十段正文：回忆检查与迁移任务在分隔线之上，答案分析在分隔线之下。 */
function tenSections(practiceExtra = "") {
  // 正文按真实密度写：可见区不少于 40 汉字/分钟，否则会被正文实质门拦下。
  return [
    "## 引导问题\n为什么要把已核实和待核实分开说？一句进度说明里，事实和判断混在一起时，听的人只能自己猜哪一句可以当真。" +
      "今天的练习不是写得漂亮，而是让读的人在两分钟内分清哪些内容已经确认、哪些还需要回去补证据。",
    "## 回忆检查\n1. 什么算可核对的事实？\n2. 一条判断至少需要几条依据？\n" +
      "先不急着写，用一句话回答这两个问题。答不上来说明上一节的概念还没落地，先回去看示范里的两条对照，再回来做今天的练习。",
    "## 概念\n结论要建立在可核对的事实上。事实指能追到具体记录、数字或当事人确认的事项；判断指你基于这些事实给出的解释与建议。" +
      "把两者分开写，读的人才可能反驳你的判断、核对你的依据。把判断写成事实，等于要求对方无条件接受，这是汇报里最常见的失真。" +
      "判断要有依据，依据要有对象：谁确认的、哪条记录、什么时间。缺一不可。" +
      "反过来，一条事实若没有对象，它就不是事实而是转述，转述在汇报里只能算待核实。" +
      "把每条事实写成「时间加来源加内容」的三段式，读的人不必追问就能自己核对。",
    "## 示范\n第一步列出已核实事项，因为来源可复查。例如：本周三的评审会纪要与需求单编号一致，两个来源互相印证。" +
      "第二步标注待核实事项，因为来源尚未确认。例如：供应商口头承诺的交付日期尚无邮件确认，先记为待核实，不写进承诺。" +
      "第三步给结论，结论只能引用前两步里的内容，不新增未经核对的判断。三步顺序不能颠倒，先有事实再下结论。" +
      "示范里的三句结论分别对应一条事实或一条待核实，读的人顺着编号就能回到依据。" +
      "如果某条结论找不到对应编号，说明结论里混进了没有依据的判断，需要删掉或降级。",
    "## 边界\n不把未知说成已确认。待核实不等于不写，而是要写清缺什么、谁去补、什么时候补。也不要为了显得严谨把所有内容都标成待核实，" +
      "那样读的人同样拿不到可用信息。已核实事项要给出可追的来源，待核实事项要给出补齐的动作。" +
      "边界还包括时间：昨天的核实结论今天可能已经过期，跨天复用时要重新确认一次。" +
      "写清适用范围，比写更多细节更有用。",
    "## 练习\n写一句进度说明。完成标准：至少含一条已核实事实与一条待核实事项。" + practiceExtra,
    "## 迁移任务\n换一个场景再写一次进度说明。比如把本周的排期变化写成一句结论，同样要求一条已核实事实加一条待核实事项。",
    "---",
    "## 参考分析\n只有已核对的事项可以作为确定依据。判断部分要能指回具体依据，指不回去的判断应当降级为待核实。" +
      "若结论引用了未在已核实清单里出现的内容，这份说明就不合格，需要回到事实清单补齐或在结论里删除。",
    "## 自查\n每条依据是否有明确对象？结论里有没有出现未在清单中出现的判断？待核实事项是否写清了补齐动作？",
    "## 记忆提示\n事实与判断分开。先列事实，再下结论，缺依据的判断降级为待核实。",
  ].join("\n\n");
}

const legacyEight = [
  "## 引导问题\n为什么要区分？", "## 概念\n结论要可核对。", "## 示范\n先列事实再下判断。",
  "## 边界\n不把未知说成已确认。", "## 练习\n写一句进度说明。", "---",
  "## 参考分析\n只有已核对的事项可作依据。", "## 自查\n依据有对象吗？", "## 记忆提示\n事实与判断分开。",
].join("\n\n");

function design(overrides: Record<string, unknown> = {}) {
  return {
    primary_concept: "First",
    objective: "写出一句含已核实与待核实事项的进度说明",
    concepts_used: ["First"],
    estimated_read_minutes: 1,
    estimated_practice_minutes: 14,
    exercise_rubric: [
      { title: "事实可核对", standard: "至少一条事实能追到来源。" },
      { title: "区分待核实事项", standard: "待核实事项单独标注，不冒充已确认。" },
    ],
    covers: [],
    ...overrides,
  };
}

const solvable = { answerable: true, missing_conditions: [], expected_points: ["一条已核实事实", "一条待核实事项"], confidence: 0.9 };
const unsolvable = { answerable: false, missing_conditions: ["缺少可核对事实的判定口径"], expected_points: [], confidence: 0.8 };
const blueprint = { number: 1, topic: "First", goal: "Explain", minutes: 15, kind: "lesson" as const };

function setup(options: { solve?: Record<string, unknown>[]; lesson?: Record<string, unknown>[]; conflicts?: string[][] } = {}) {
  const now = new Date("2026-11-25T08:00:00Z");
  const repository = new InMemoryLightTickRepository();
  const native = new NativeLearningService(repository, true, () => now);
  const routes = new LearningRouteService(native);
  const work = new LearningWorkService(routes, new InMemoryJobQueue());
  const calls: { body: Record<string, any>; instruction: string; request: LLMCompletionRequest }[] = [];
  let lessonCall = 0;
  let solveCall = 0;
  let caseCall = 0;
  const llm = {
    complete: async (request: LLMCompletionRequest) => {
      const instruction = String(request.messages[1]!.content);
      const body = JSON.parse(instruction.split("\nINPUT_JSON=")[1]!);
      calls.push({ body, instruction, request });
      const output = body.candidate_lesson !== undefined
        ? { conflicts: options.conflicts?.[caseCall++] ?? [] }
        : body.teaching_body !== undefined
        ? (options.solve?.[solveCall++] ?? solvable)
        : (options.lesson?.[lessonCall++] ?? { content: tenSections(), references: source.title, design: design() });
      return { provider: "fake", providerModel: "lesson-quality", modelKey: "lesson-quality", text: JSON.stringify(output) };
    },
  };
  const runner = new LearningWorkRunner(work, llm, {
    readFile: async () => { throw new Error("Lesson quality fixtures read no owner files."); },
    fetchUrl: async () => { throw new Error("Lesson quality fixtures fetch no URLs."); },
  });
  return { repository, native, routes, work, runner, calls };
}

async function draftLesson(f: ReturnType<typeof setup>, key: string) {
  await f.routes.save(owner, routeId, { base_revision: 0, ...routeFixture() }, key + "-route");
  const route = await f.routes.publish(owner, routeId, { base_revision: 1 }, key + "-publish");
  const job = await f.work.create(owner, {
    kind: "lesson_draft", route_id: routeId, base_revision: route.revision, number: 1, sources: [source],
  }, key + "-lesson");
  await f.runner.execute(owner, job.id);
  return f.work.read(owner, job.id);
}

// 例 1：通过。design 与盲解结论都留档，正文不含裁决。
test("a well designed lesson passes the design gate and records its blind solve verdict", async () => {
  const f = setup();
  const result = await draftLesson(f, "quality-pass");
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(result.output.design.primary_concept, "First");
  assert.equal(result.output.design.design_check.blueprint_minutes, 15);
  assert.ok(Math.abs(result.output.design.design_check.workload_deviation) <= 0.3);
  assert.equal(result.output.solvability.answerable, true);
  assert.equal(result.output.solvability.repairs, 0);
  assert.equal(result.output.prompt_version, "1.26.0");
  assert.doesNotMatch(result.output.content, /answerable|missing_conditions/);
  assert.equal(f.calls.length, 2, "one lesson call plus one blind solve call");
  // 3.2 盲解输入只拿目标、评分标准、回忆检查至练习的正文与来源摘要。
  const solve = f.calls[1]!.body;
  assert.equal(solve.objective, design().objective);
  assert.deepEqual(solve.exercise_rubric, ["事实可核对：至少一条事实能追到来源。", "区分待核实事项：待核实事项单独标注，不冒充已确认。"]);
  assert.match(solve.teaching_body, /回忆检查/);
  assert.doesNotMatch(solve.teaching_body, /参考分析|自查|记忆提示|迁移任务/);
  assert.equal(solve.approved_sources[0].digest.length > 0, true);
  assert.equal(f.calls[1]!.request.usageOwner.userId, owner.userId, "3.5 复用同一计费主体");
});

// 例 2：主概念不符。
test("目标只点名产物与规格、动词不在表里时也能放行", () => {
  // 课程 F 第 2/3 节实测：动词「撰写」漏表，整节课被判成只有了解。
  const objective = "基于给定的项目数据卡片，撰写一份包含背景、目标、范围、计划、风险五个核心部分且数据准确的一页简报草案。";
  assert.doesNotThrow(() => validateLessonDesign(design({ objective }), blueprint, tenSections()));
});

test("目标用「组合 / 产出 / 验证」这类动作时不被当成只有了解", () => {
  const objective = "组合背景、目标和里程碑，产出符合金字塔原理的简报前两页草稿，并通过自查清单验证其完整性。";
  assert.doesNotThrow(() => validateLessonDesign(design({ objective }), blueprint, tenSections()));
});

test("a primary concept outside the blueprint topic is rejected with a fixable reason", () => {
  assert.throws(
    () => validateLessonDesign(design({ primary_concept: "Second" }), blueprint, tenSections()),
    (error: any) => error.statusCode === 422 && /is not part of the blueprint topic/.test(error.message),
  );
});

// 例 3：目标不可观察。
test("an objective that only says 了解 or 熟悉 is rejected", () => {
  for (const objective of ["了解这个概念", "熟悉进度说明"]) {
    assert.throws(
      () => validateLessonDesign(design({ objective }), blueprint, tenSections()),
      (error: any) => error.statusCode === 422 && /observable action|executable commitment/.test(error.message),
    );
  }
});

// 例 3b：可观察目标不因用词变体被误杀（2026-11-25 真实语料回归）。
test("an objective with a concrete action verb passes even when another word leads", () => {
  const objectives = [
    "学员能将杂乱的工作描述重写为以核心结论开头的一句话，确保听众在前5秒获取关键信息。",
    "学员能在三分钟内概括本周进展并列出两项待决事项。",
    "学习者能够使用“背景-行动-结果”模型，在45秒内口述一项当前工作进展，且陈述中包含可验证的具体事实或数字。",
  ];
  for (const objective of objectives) {
    assert.doesNotThrow(() => validateLessonDesign(design({ objective }), blueprint, tenSections()));
  }
});

/** 真实空课形态：可见区只有两百多字，靠声明练习时长凑满分钟。 */
function thinSections() {
  return [
    "## 引导问题\n为什么要区分事实和判断？",
    "## 回忆检查\n1. 什么算可核对的事实？",
    "## 概念\n结论要建立在可核对的事实上。",
    "## 示范\n先列事实，再下结论。",
    "## 边界\n不把未知说成已确认。",
    "## 练习\n写一句进度说明。完成标准：至少含一条已核实事实与一条待核实事项。",
    "## 迁移任务\n换一个场景再写一次。",
    "---",
    "## 参考分析\n只有已核对的事项可以作为依据。",
    "## 自查\n依据有对象吗？",
    "## 记忆提示\n事实与判断分开。",
  ].join("\n\n");
}

// 例 3d：分钟数自洽但正文是空壳，必须被正文实质门拦下，并给出可定向修复的理由。
// 20 分钟以上长课有更硬的篇幅门槛（45 字/分钟 → 900 字起，release-readiness 2.1）。
test("a lesson whose body barely exists is rejected even when the minutes add up", () => {
  const long = { number: 2, topic: "First", goal: "Explain", minutes: 20, kind: "lesson" as const };
  assert.throws(
    () => validateLessonDesign(design({ estimated_practice_minutes: 19 }), long, thinSections()),
    (error: any) =>
      error.statusCode === 422 &&
      /needs at least 900/.test(error.message) &&
      error.details?.lesson_code_gate === true &&
      Array.isArray(error.details?.repair_targets),
  );
});

// 20 分钟课的篇幅门槛是 900 字（45 字/分钟），比 15 分钟以下的 40 字/分钟更硬。
test("a twenty minute lesson is held to a harder substance floor than a short lesson", () => {
  const long = { number: 2, topic: "First", goal: "Explain", minutes: 20, kind: "lesson" as const };
  // 把补充正文插进可见区（分隔线以上）：约 810 字——对 40 字/分钟（800）够、对 45 字/分钟（900）不够，必须被拦。
  const eighty = thinSections().replace("## 迁移任务", `## 补充说明\n${"核对来源并标注口径".repeat(88).slice(0, 700)}\n\n## 迁移任务`);
  assert.throws(
    () => validateLessonDesign(design({ estimated_practice_minutes: 19 }), long, eighty),
    (error: any) => error.statusCode === 422 && /needs at least 900/.test(error.message),
  );
  // 同样密度放到 15 分钟课（门槛 600）就是达标的：长短课门槛不同。
  const short = { number: 2, topic: "First", goal: "Explain", minutes: 15, kind: "lesson" as const };
  assert.ok(validateLessonDesign(design({ estimated_practice_minutes: 13 }), short, eighty).design_check.cjk_characters >= 600);
});

// 例 3c：目标短到无法核对也算不合格。
test("an objective too short to check is rejected", () => {
  assert.throws(
    () => validateLessonDesign(design({ objective: "写出" }), blueprint, tenSections()),
    (error: any) => error.statusCode === 422 && /too short/.test(error.message),
  );
});

// 例 4：评分维度不足。
test("an exercise rubric with fewer than two dimensions is rejected", () => {
  assert.throws(
    () => validateLessonDesign(design({ exercise_rubric: [{ title: "事实可核对", standard: "至少一条事实能追到来源。" }] }), blueprint, tenSections()),
    (error: any) => error.statusCode === 422 && /two to eight/.test(error.message),
  );
  assert.throws(
    () => validateLessonDesign(design({ exercise_rubric: [{ title: "事实可核对", standard: "至少一条事实能追到来源。" }, { title: "区分待核实事项", standard: "  " }] }), blueprint, tenSections()),
    (error: any) => error.statusCode === 422,
  );
});

// 例 5：工作量超限。
test("a lesson whose workload exceeds the blueprint budget by more than 30% is rejected", () => {
  assert.throws(
    () => validateLessonDesign(design({ estimated_practice_minutes: 40 }), blueprint, tenSections()),
    (error: any) => error.statusCode === 422 && /minutes (?:is below|exceeds) .{0,40}for the blueprint/.test(error.message),
  );
  // 压缩范围而不是压缩标题：预算内的练习分钟仍然通过。
  // 开放列举型练习（无给定素材、无唯一答案）判为不可判定，并要求改成可核对输出。
  // 练习段是开放列举、且没给出要处理的素材时判不可判定，要求把材料写进练习并逐条核对。
  const collecting = "找出五个常用的模糊形容词，为其寻找对应的可测量替代指标。";
  assert.throws(() => validateLessonDesign(design(), blueprint, tenSections(collecting)), /open collection has no checkable answer/);
  // 同样一句给出清单后即可核对，不再拒绝。
  const withMaterial = "找出五个常用的模糊形容词，给定清单如下：进展顺利、基本完成、效果不错、差不多、正常。为每一项写可测量替代指标。";
  assert.ok(validateLessonDesign(design(), blueprint, tenSections(withMaterial)).design_check.total_minutes > 0);

    // 主概念可以出自蓝图 goal / exercise：真实语料（课程 B 第 2 节）topic 是
  // 「金字塔原理在简报中的应用」，而 goal 要求「运用结论先行原则重构…」，讲「结论先行」并非跑题。
  const nested = { number: 2, topic: "金字塔原理在简报中的应用",
    goal: "运用结论先行原则重构一段混乱的项目描述文本。", minutes: 8, kind: "lesson" as const };
  assert.ok(validateLessonDesign(design({ primary_concept: "结论先行", estimated_practice_minutes: 3 }), nested, tenSections()).design_check.total_minutes > 0);

  // 语序变体同样不算跑题：真实语料（课程 B 第 3 节）概念「痛点界定三要素」对 goal「…界定当前痛点」。
  const reordered = { number: 3, topic: "项目背景与问题陈述",
    goal: "撰写一段不超过100字的项目背景，清晰界定当前痛点。", minutes: 8, kind: "lesson" as const };
  assert.ok(validateLessonDesign(design({ primary_concept: "痛点界定三要素", estimated_practice_minutes: 3 }), reordered, tenSections()).design_check.total_minutes > 0);
  // 完全无关的概念仍然拒绝。
  assert.throws(() => validateLessonDesign(design({ primary_concept: "番茄工作法", estimated_practice_minutes: 3 }), reordered, tenSections()), /is not part of the blueprint/);

  // 贴边估算不再判死：8 分钟蓝图下 total 落在旧下界（5.6）附近的课应通过。
  const tight = { number: 3, topic: "First", goal: "Explain", minutes: 8, kind: "lesson" as const };
  const edge = validateLessonDesign(design({ estimated_practice_minutes: 3 }), tight, tenSections());
  assert.ok(edge.design_check.total_minutes < 5.6, "total stays below the old lower bound");
  assert.ok(edge.design_check.total_minutes >= 5.1);

  const ok = validateLessonDesign(design({ estimated_practice_minutes: 12 }), blueprint, tenSections());
  assert.ok(Math.abs(ok.design_check.workload_deviation) <= 0.3);
});

// 例 6：复习课覆盖未来课次。
test("a review lesson may only cover earlier lessons and an ordinary lesson covers none", () => {
  const review = { number: 2, topic: "Review", goal: "Transfer", minutes: 20, kind: "review" as const };
  assert.throws(
    () => validateLessonDesign(design({ primary_concept: "Review", covers: [3] }), review, tenSections()),
    (error: any) => error.statusCode === 422 && /only earlier lesson numbers/.test(error.message),
  );
  assert.throws(
    () => validateLessonDesign(design({ primary_concept: "Review", covers: [] }), review, tenSections()),
    (error: any) => error.statusCode === 422 && /must list which earlier lessons/.test(error.message),
  );
  // 普通课节误填 covers 不再判失败：服务端按蓝图裁决为空（2026-11-25 真实语料回归）。
  const normalized = validateLessonDesign(design({ covers: [1] }), blueprint, tenSections());
  assert.deepEqual(normalized.covers, []);
  // 20 分钟复习课同样受 900 字硬门槛约束：夹具补足可见区正文后应通过。
  const padded = tenSections().replace("## 迁移任务", `## 补充说明\n${"核对来源并标注口径".repeat(15).slice(0, 120)}\n\n## 迁移任务`);
  const ok = validateLessonDesign(design({ primary_concept: "Review", covers: [1] }), review, padded);
  assert.deepEqual(ok.covers, [1]);
});

// 例 7：盲解一次修复通过。
test("one targeted repair adds the missing conditions and publishes the repaired lesson", async () => {
  const f = setup({
    solve: [unsolvable, solvable],
    lesson: [
      { content: tenSections(), references: source.title, design: design() },
      { content: tenSections("\n可核对事实指来源可复查的记录。"), references: source.title, design: design() },
    ],
  });
  const result = await draftLesson(f, "quality-repair");
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(result.output.solvability.repairs, 1);
  assert.equal(result.output.solvability.answerable, true);
  assert.match(result.output.content, /可核对事实指来源可复查的记录/);
  assert.equal(f.calls.length, 4, "lesson, solve, repair, solve");
  // 3.4 修复只补条件，不改目标，也不泄露答案。
  const repair = f.calls[2]!.instruction;
  assert.match(repair, /repair_targets/);
  assert.match(repair, /缺少可核对事实的判定口径/);
  assert.match(repair, /Keep the same objective/);
  assert.match(repair, /Do not reveal the exercise answer/);
});

// 例 8：盲解三次失败 → 不发布（2026-12-06 预算 2→3：真实模型常换门再挂，两跳不够）。
test("a lesson that stays unsolvable after three repairs fails and is never published", async () => {
  const f = setup({ solve: [unsolvable, unsolvable, unsolvable, unsolvable] });
  const result = await draftLesson(f, "quality-unsolvable");
  assert.equal(result.status, "failed");
  assert.equal(result.error_code, "LEARNING_OUTPUT_INVALID");
  assert.equal(result.output, null);
  assert.equal(f.calls.length, 8, "首稿盲解 + 三次修复各带一次盲解，预算用尽即收口");
  assert.equal((await f.repository.learningRoutes.listRouteLessonLinks(owner, routeId)).length, 0);
});

// 盲解失败不能只留一句「unsolvable」：缺失条件与蓝图要素缺口必须落到 work 文档，供事后复核。
test("an unsolvable lesson records the blind solve diagnostics for later review", async () => {
  const f = setup({ solve: [unsolvable, unsolvable, unsolvable, unsolvable] });
  const result = await draftLesson(f, "quality-unsolvable-diagnostics");
  assert.equal(result.status, "failed");
  const raw = await f.work.store.get(owner, result.id);
  assert.equal(raw.status, "failed");
  const diagnostics = raw.diagnostics as Record<string, any>;
  assert.equal(diagnostics.stage, "after_repair");
  assert.equal(diagnostics.answerable, false);
  assert.deepEqual(diagnostics.missing_conditions, ["缺少可核对事实的判定口径"]);
  assert.ok(Array.isArray(diagnostics.item_flaws));
  assert.ok(diagnostics.content_chars > 0);
  assert.ok(Array.isArray(diagnostics.element_gaps));
});

// 要素缺口只记录不判失败：练习要求了责任人与截止时间、素材里都没有时列出缺口。
test("构造型练习缺学员本该自拟的数值与日期不算不可解", () => {
  // 课程 I 第 2 节实测：改写练习被判「缺少 NPS 基准、截止日期、衡量渠道」，两次修复后仍报废。
  const verdict = { answerable: false, expected_points: [], confidence: 0.9,
    missing_conditions: ["当前用户满意度或NPS的具体基准数值", "明确的截止日期或时间框架（如具体日期）", "指定的衡量渠道或工具（如NPS调研、系统数据）"] };
  assert.equal(constructiveExercisePass(verdict, "把模糊意图改写成一条符合 SMART 原则的目标语句").answerable, true);
  // 缺的不是「本职该自拟的东西」时不能放行：判定口径必须来自正文。
  assert.equal(constructiveExercisePass({ ...verdict, missing_conditions: ["正文没有给出 SM A RT 中 R 的判定口径"] }, "改写目标语句").answerable, false);
  // 不是构造型练习，一律维持原判。
  assert.equal(constructiveExercisePass(verdict, "根据给定数据计算本季度留存率").answerable, false);
});

test("element gaps name what the blueprint asks for but the material never supplies", () => {
  const exercise = "把三条模糊请求改写成含责任人、截止时间的请求语句。";
  assert.deepEqual(elementGaps(exercise, "办公写作要点：结论先行，依据可追溯。"), ["责任人", "截止时间"]);
  const covered = "改写给回应人后截止时间为周五，由运营张三负责。";
  assert.deepEqual(elementGaps(exercise, covered), []);
});

// 缺口收口：浏览器本地模型只跑一跳生成，无法盲解。输出留 solvability_skipped 标记，
// 采用（发布）缺了这根拐杖就必须显式确认，未确认不得静默发布。
test("a browser-generated lesson is marked unchecked and cannot be adopted without confirmation", async () => {
  const f = setup();
  await f.routes.save(owner, routeId, { base_revision: 0, ...routeFixture() }, "browser-route");
  const route = await f.routes.publish(owner, routeId, { base_revision: 1 }, "browser-publish");
  const job = await f.work.create(owner, {
    kind: "lesson_draft", route_id: routeId, base_revision: route.revision, number: 1, sources: [source],
  }, "browser-lesson");
  const row = (await f.work.store.get(owner, job.id))!;
  const output = { content: tenSections(), references: source.title, source_digests: [], prompt_version: "1.25.0",
    scene_key: "learning_lesson", provider: "browser_personal", model: "browser-local", design: design(),
    solvability_skipped: true };
  await f.work.store.save({ ...row, revision: row.revision + 1, status: "succeeded", output, fence: null, leaseUntil: null }, row.revision);
  const draft = (await f.work.store.get(owner, job.id))!;
  const body = { base_revision: draft.revision, base_route_revision: route.revision, expected_digest: digest(output) };
  await assert.rejects(f.work.adopt(owner, job.id, body, "browser-adopt-blind"), (error: any) =>
    error.statusCode === 409 && error.code === "LIGHTTICK_LESSON_SOLVABILITY_UNVERIFIED");
  assert.equal((await f.repository.learningRoutes.listRouteLessonLinks(owner, routeId)).length, 0, "拒绝时不产生发布链接");
  const adopted: any = await f.work.adopt(owner, job.id, { ...body, acknowledge_unverified: true }, "browser-adopt-confirmed");
  assert.equal((await f.repository.learningRoutes.listRouteLessonLinks(owner, routeId)).length, 1);
  assert.ok(adopted.result, JSON.stringify(adopted));
});

// 反向守卫：服务端课节带盲解结论，采用不需要额外的确认，门不能误伤正常路径。
test("a server lesson with a solvability verdict is adopted without an acknowledgement", async () => {
  const f = setup();
  const result = await draftLesson(f, "quality-adopt-server");
  assert.equal(result.status, "succeeded");
  assert.ok(result.output.solvability);
  const route = await f.repository.learningRoutes.getLearningRoute(owner, routeId);
  const adopted: any = await f.work.adopt(owner, result.id, {
    base_revision: result.revision, base_route_revision: route!.revision, expected_digest: result.output_digest,
  }, "quality-adopt-server-flagless");
  assert.ok(adopted.result, JSON.stringify(adopted));
});

// A 路线：design 必填。八段草稿不再退回最低要求，也不再有跳过盲解的短路。
test("a lesson draft without a design block is rejected instead of falling back to eight sections", async () => {
  const f = setup({ lesson: [{ content: legacyEight, references: source.title }] });
  const result = await draftLesson(f, "quality-legacy-eight");
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.equal(result.error_code, "LEARNING_OUTPUT_INVALID");
  assert.equal(result.output, null);
  assert.equal(f.calls.length, 1, "a rejected draft stops before the blind solve stage");
  assert.equal((await f.repository.learningRoutes.listRouteLessonLinks(owner, routeId)).length, 0);
});

test("the lesson output schema requires the design block", () => {
  assert.deepEqual(LESSON_OUTPUT_SCHEMA.required, ["content", "references", "design"]);
  assert.ok(LESSON_OUTPUT_SCHEMA.properties.design);
});

// A 路线：历史正文可读不靠运行时豁免，靠「校验只在写入路径可达」。
// 生成与发布（2.1 冻结 design）允许消费；任何把设计校验拉到读/反馈路径的改动都会让本用例失败。
test("published legacy content stays readable because the design validator is reachable only on write paths", () => {
  const root = new URL("../../src/", import.meta.url);
  const offenders: string[] = [];
  const walk = (dir: URL) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const child = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith(".ts")) {
        const text = readFileSync(child, "utf8");
        if (!text.includes("lesson-design.validation.ts")) continue;
        if (["lesson-design.validation.ts", "learning-work-generation.ts", "native-learning.service.ts"].includes(entry.name)) continue;
        offenders.push(entry.name);
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, [], "only the generation and publish paths may consume the design validator");
});

// 5.2 回归：十段正文的分隔线与答案分区不变。
test("the ten-section body keeps answers below the separator and the blind solve slice stops at the transfer task", () => {
  const content = tenSections();
  const body = solvabilityBody(content);
  assert.match(body, /练习/);
  assert.doesNotMatch(body, /迁移任务|参考分析/);
  const input = solvabilityInput(design() as any, content, [{ title: source.title, content: source.text, digest: "d".repeat(64), source: { kind: "text" } }]);
  assert.equal(input.approved_sources.length, 1);
  assert.throws(() => parseSolvability({ ...unsolvable, missing_conditions: [] }), { statusCode: 422 });
  assert.throws(() => parseSolvability({ ...solvable, confidence: 1.4 }), { statusCode: 422 });
  assert.deepEqual(parseSolvability(solvable), solvable);
});
// 4.3：盲解 schema 只扩展可选成员，旧输出继续合法；缺席不产出空洞键，给了才校验格式。
test("solvability schema extends solved_answer and item_flaws as optional members", () => {
  assert.deepEqual(SOLVABILITY_OUTPUT_SCHEMA.required, ["answerable", "missing_conditions", "expected_points", "confidence"]);
  const props = SOLVABILITY_OUTPUT_SCHEMA.properties as Record<string, any>;
  assert.equal(props.solved_answer.maxLength, 1200);
  assert.equal(props.item_flaws.maxItems, 8);
  const closed = {
    answerable: true, missing_conditions: [] as string[], expected_points: ["36"], confidence: 0.8,
    solved_answer: "36", item_flaws: ["选项 B 与正文矛盾"],
  };
  assert.deepEqual(parseSolvability(closed), closed, "可选成员按原样留档");
  assert.deepEqual(parseSolvability(solvable), solvable, "旧输出不带新键时不得补出空键");
  assert.deepEqual(parseSolvability({ ...solvable, solved_answer: "  " }), solvable, "空作答视同未作答");
  assert.throws(() => parseSolvability({ ...solvable, solved_answer: "x".repeat(1201) }), { statusCode: 422 });
  assert.throws(() => parseSolvability({ ...solvable, item_flaws: Array.from({ length: 9 }, () => "缺陷") }), { statusCode: 422 });
  assert.throws(() => parseSolvability({ ...solvable, item_flaws: [""] }), { statusCode: 422 });
  assert.throws(() => parseSolvability({ ...solvable, item_flaws: "不是列表" }), { statusCode: 422 });
});

// 8.3：灰度按 owner 开启、豁免必须带原因、一键回退到上一版盲解提示词。
async function withEnv<T>(values: Record<string, string | undefined>, body: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await body();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("rollout policy defaults to enforcing every gate and never invents a waiver", () => {
  const current = lessonRollout(owner, {});
  assert.equal(current.gateWaiver, null);
  assert.equal(current.promptVersion, "1.26.0");
  assert.match(current.solvabilityPrompt, /solved_answer/);
  assert.throws(() => lessonRollout(owner, { LIGHTTICK_LESSON_GATE_POLICY: "half" }), { statusCode: 503 });
  assert.throws(() => lessonRollout(owner, { LIGHTTICK_LESSON_GATE_POLICY: "off" }), { statusCode: 503 });
  assert.throws(() => lessonRollout(owner, { LIGHTTICK_LESSON_GATE_POLICY: "rollback", LIGHTTICK_LESSON_GATE_REASON: "  " }), { statusCode: 503 });
  const cohort = lessonRollout(owner, { LIGHTTICK_LESSON_GATE_POLICY: "cohort", LIGHTTICK_LESSON_GATE_COHORT: "someone-else" });
  assert.deepEqual(cohort.gateWaiver, { policy: "cohort", reason: "owner_outside_gate_cohort", gates: ["lesson_code_gates"] });
  assert.equal(lessonRollout(owner, { LIGHTTICK_LESSON_GATE_POLICY: "cohort", LIGHTTICK_LESSON_GATE_COHORT: "other, " + owner.userId }).gateWaiver, null);
});

test("an owner outside the gate cohort generates with an explicit waiver instead of a silent downgrade", async () => {
  const violation = { content: tenSections("以下哪项不属于已核实事实？"), references: source.title, design: design() };
  await withEnv({ LIGHTTICK_LESSON_GATE_POLICY: "cohort", LIGHTTICK_LESSON_GATE_COHORT: "another-owner", LIGHTTICK_LESSON_GATE_REASON: undefined }, async () => {
    const f = setup({ lesson: [violation] });
    const result = await draftLesson(f, "quality-waiver-cohort");
    assert.equal(result.status, "succeeded", JSON.stringify(result));
    assert.match(result.output.content, /不属于/, "代码门被豁免，违例内容原样保留");
    assert.deepEqual(result.output.lesson_gate_waivers, { policy: "cohort", reason: "owner_outside_gate_cohort", gates: ["lesson_code_gates"] });
    assert.equal(f.calls.length, 2, "跳过代码门后只调用课节生成与盲解各一次");
  });
});

test("an owner inside the cohort still hits the code gate", async () => {
  const violation = { content: tenSections("以下哪项不属于已核实事实？"), references: source.title, design: design() };
  await withEnv({ LIGHTTICK_LESSON_GATE_POLICY: "cohort", LIGHTTICK_LESSON_GATE_COHORT: owner.userId }, async () => {
    const f = setup({ lesson: [violation, violation, violation, violation] });
    const result = await draftLesson(f, "quality-waiver-enforced");
    assert.equal(result.status, "failed", JSON.stringify(result));
    assert.equal(result.output, null);
    assert.equal(result.error_code, "LEARNING_OUTPUT_INVALID");
  });
});

test("rollback both skips the gates and uses the previous blind solve prompt", async () => {
  await withEnv({ LIGHTTICK_LESSON_GATE_POLICY: "rollback", LIGHTTICK_LESSON_GATE_REASON: "P0 rollback drill: code gate false positive under review" }, async () => {
    const f = setup();
    const result = await draftLesson(f, "quality-rollback");
    assert.equal(result.status, "succeeded", JSON.stringify(result));
    assert.equal(result.output.prompt_version, PREVIOUS_PROMPT_VERSION);
    assert.equal(result.output.lesson_gate_waivers.policy, "rollback");
    assert.match(result.output.lesson_gate_waivers.reason, /rollback drill/);
    assert.doesNotMatch(f.calls[1]!.instruction.split("\nOUTPUT_JSON_SCHEMA=")[0]!, /solved_answer/, "回退窗口不发送新提示词");
    assert.match(result.output.content, /参考分析/, "回退不改写已生成正文");
  });
});

test("an unrecorded waiver reason fails the generation instead of running gates off", async () => {
  await withEnv({ LIGHTTICK_LESSON_GATE_POLICY: "off", LIGHTTICK_LESSON_GATE_REASON: undefined }, async () => {
    const f = setup();
    const result = await draftLesson(f, "quality-waiver-no-reason");
    assert.equal(result.status, "failed", JSON.stringify(result));
    assert.equal(result.output, null);
    assert.equal(result.error_code, "LIGHTTICK_APP_DISABLED");
    assert.equal(f.calls.length, 0, "配置不完整时一次模型调用都不发生");
  });
});

// 4.7–4.9：代码门违例只重出一次，修复后仍违例则拒稿，绝不静默发布。
test("a repairable code gate violation triggers exactly one targeted regeneration", async () => {
  const violation = {
    content: tenSections("以下哪项不属于已核实事实？"), references: source.title, design: design(),
  };
  const f = setup({ lesson: [violation, { content: tenSections(), references: source.title, design: design() }] });
  const result = await draftLesson(f, "quality-code-gate-repair");
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(f.calls.length, 3, "lesson, one targeted regeneration, one blind solve");
  const repair = f.calls[1]!.instruction;
  assert.match(repair, /repair_targets/);
  assert.match(repair, /negative form/);
  assert.equal(result.output.solvability.repairs, 1);
});

test("missing a required lesson section triggers one targeted regeneration", async () => {
  // 线上第 3 课真实事故：模型把「迁移任务」写成「迁移练习」，正文其余部分完整。
  const missing = {
    content: tenSections().replace("## 迁移任务", "## 迁移练习"), references: source.title, design: design(),
  };
  const f = setup({ lesson: [missing, { content: tenSections(), references: source.title, design: design() }] });
  const result = await draftLesson(f, "quality-missing-section-repair");
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(f.calls.length, 3, "lesson, one targeted regeneration, one blind solve");
  const repair = f.calls[1]!.instruction;
  assert.match(repair, /repair_targets/);
  assert.match(repair, /迁移任务/);
  assert.equal(result.output.solvability.repairs, 1);
});

test("a missing section that survives all regenerations still fails", async () => {
  const missing = {
    content: tenSections().replace("## 迁移任务", "## 迁移练习"), references: source.title, design: design(),
  };
  const f = setup({ lesson: [missing, missing, missing, missing] });
  const result = await draftLesson(f, "quality-missing-section-second-fail");
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.equal(result.error_code, "LEARNING_OUTPUT_INVALID");
  assert.equal(f.calls.length, 4, "三次修复用尽后不再重出");
});

test("a code gate violation that survives all regenerations fails and is never published", async () => {
  const violation = { content: tenSections("以下哪项不属于已核实事实？"), references: source.title, design: design() };
  const f = setup({ lesson: [violation, violation, violation, violation] });
  const result = await draftLesson(f, "quality-code-gate-second-fail");
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.equal(result.error_code, "LEARNING_OUTPUT_INVALID");
  assert.equal(result.output, null);
  assert.equal(f.calls.length, 4, "三次修复用尽后不再重出");
  assert.equal((await f.repository.learningRoutes.listRouteLessonLinks(owner, routeId)).length, 0);
});

// 4.6 B3 是 fatal：算式不等不给修复机会，直接拒稿。
test("an arithmetic gate failure is fatal and never spends a repair", async () => {
  const f = setup({ lesson: [{ content: tenSections("核对算式：12 + 8 = 21。"), references: source.title, design: design() }] });
  const result = await draftLesson(f, "quality-arithmetic-fatal");
  assert.equal(result.status, "failed", JSON.stringify(result));
  assert.equal(result.error_code, "LEARNING_OUTPUT_INVALID");
  assert.equal(f.calls.length, 1, "fatal gate stops before any regeneration");
});


test("case fact conflicts are targeted for repair and never pass when all repairs still conflict", async () => {
  const wrong = "北辰客户门户的所有功能已经完工。";
  const right = "北辰客户门户10项功能完成8项，剩2项联调。";
  for (const alwaysWrong of [false, true]) {
    const first = { content: tenSections(wrong), references: source.title, design: design() };
    const corrected = { ...first, content: tenSections(right) };
    const f = setup({
      lesson: [first, alwaysWrong ? first : corrected, first, first],
      conflicts: [[wrong + "应保留剩2项联调。"], ...(alwaysWrong ? [[wrong], [wrong], [wrong]] : [[]])],
    });
    const fixture = routeFixture();
    fixture.brief.goal = "共享案例：" + right;
    await f.routes.save(owner, routeId, { base_revision: 0, ...fixture }, "case-route");
    const route = await f.routes.publish(owner, routeId, { base_revision: 1 }, "case-publish");
    const job = await f.work.create(owner, { kind: "lesson_draft", route_id: routeId, base_revision: route.revision,
      number: 1, sources: [source] }, "case-lesson");
    await f.runner.execute(owner, job.id);
    const result = await f.work.read(owner, job.id);
    const audits = f.calls.filter(call => call.body.candidate_lesson !== undefined);
    assert.equal(audits.length, alwaysWrong ? 4 : 2);
    assert.equal(audits[0]?.body.confirmed_course_goal, fixture.brief.goal);
    assert.ok(f.calls.some(call => call.instruction.includes("Course case conflict:")));
    if (alwaysWrong) {
      assert.equal(result.error_code, "LEARNING_OUTPUT_INVALID");
      assert.equal(result.output, null);
    } else {
      assert.equal(result.status, "succeeded");
      assert.ok(result.output!.content.includes(right));
      assert.ok(!result.output!.content.includes(wrong));
    }
  }
});

// release-readiness 2.1：配额指令按段细化——短课 70% 完成线，20 分钟以上长课 85% + 硬门槛；
// C4 示例人物来源规则（教学虚构标注）必须写进课节指令。
test("quota instructions harden for twenty minute lessons and carry the example provenance rule", async () => {
  // 短课（15 分钟）：70% 完成线、无硬门槛表述。
  const f = setup();
  await f.routes.save(owner, routeId, { base_revision: 0, ...routeFixture() }, "quota-route");
  const route = await f.routes.publish(owner, routeId, { base_revision: 1 }, "quota-publish");
  const shortJob = await f.work.create(owner, {
    kind: "lesson_draft", route_id: routeId, base_revision: route.revision, number: 1, sources: [source],
  }, "quota-short");
  await f.runner.execute(owner, shortJob.id);
  const shortInstruction = f.calls.filter(c => c.body.lesson)[0]!.instruction;
  assert.ok(/under 70% of its share/.test(shortInstruction), shortInstruction);
  assert.ok(!/hard floor/.test(shortInstruction), shortInstruction);
  assert.ok(/teaching fiction/.test(shortInstruction), shortInstruction);

  // 长课（20 分钟）：85% 完成线 + 硬门槛表述。
  const rf = routeFixture();
  const longRf = { ...rf, document: { ...rf.document, lessons: [{ ...rf.document.lessons[0], minutes: 20 }, rf.document.lessons[1]] } };
  const g = setup();
  await g.routes.save(owner, routeId, { base_revision: 0, ...longRf }, "quota-long-route");
  const longRoute = await g.routes.publish(owner, routeId, { base_revision: 1 }, "quota-long-publish");
  const longJob = await g.work.create(owner, {
    kind: "lesson_draft", route_id: routeId, base_revision: longRoute.revision, number: 1, sources: [source],
  }, "quota-long");
  await g.runner.execute(owner, longJob.id);
  const longInstruction = g.calls.filter(c => c.body.lesson)[0]!.instruction;
  assert.ok(/under 85% of its share/.test(longInstruction), longInstruction);
  assert.ok(/hard floor/.test(longInstruction), longInstruction);
  assert.ok(/teaching fiction/.test(longInstruction), longInstruction);
});

// B2 答案一致性：盲解与参考分析的唯一结论不一致时，只定向重写一次参考分析；
// 仍不一致不拦发布，带着 answer_key: suspect 留档供复核（盲解者也可能答错）。
test("a blind solve contradicting the answer key gets one re-derivation and then publishes flagged suspect", async () => {
  const keyed = tenSections().replace("## 参考分析\n", "## 参考分析\n答案：42。\n");
  const f = setup({
    solve: [
      { ...solvable, solved_answer: "答案是 35" },
      { ...solvable, solved_answer: "答案是 35" },
    ],
    lesson: [
      { content: keyed, references: source.title, design: design() },
      { content: keyed, references: source.title, design: design() },
    ],
  });
  const result = await draftLesson(f, "quality-answer-key-suspect");
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(result.output.solvability.answer_key, "suspect");
  assert.match(result.output.solvability.answer_consistency[0], /35 but the reference analysis gives 42/);
  assert.equal(result.output.solvability.repairs, 1);
  assert.equal(f.calls.length, 4, "lesson, solve, re-derivation, solve");
  assert.match(f.calls[2]!.instruction, /answer key may be wrong/);
});

// 反向守卫：盲解与答案键一致时不产生修复，answer_key 记 consistent。
test("a blind solve matching the answer key records answer_key consistent without a repair", async () => {
  const keyed = tenSections().replace("## 参考分析\n", "## 参考分析\n答案：0.8。\n");
  const f = setup({
    solve: [{ ...solvable, solved_answer: "答案是 80%" }],
    lesson: [{ content: keyed, references: source.title, design: design() }],
  });
  const result = await draftLesson(f, "quality-answer-key-consistent");
  assert.equal(result.status, "succeeded", JSON.stringify(result));
  assert.equal(result.output.solvability.answer_key, "consistent");
  assert.equal(result.output.solvability.answer_consistency, undefined);
  assert.equal(result.output.solvability.repairs, 0);
  assert.equal(f.calls.length, 2, "lesson plus one blind solve; no repair round");
});
