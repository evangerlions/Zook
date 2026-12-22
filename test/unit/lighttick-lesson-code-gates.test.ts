import assert from "node:assert/strict";
import test from "node:test";
import { lessonCodeGates, lessonRegions } from "../../src/modules/lighttick/learning/lesson-code-gates.ts";
import { readingMinutes, validateLessonDesign } from "../../src/modules/lighttick/learning/lesson-design.validation.ts";
import { validateLearningGeneration } from "../../src/modules/lighttick/learning/learning-work-generation.ts";
import type { LearningWork } from "../../src/modules/lighttick/learning/learning-work.types.ts";

/** 十段骨架；默认可见区已按 8 分钟课补足实质门（≥320 汉字），参数可继续调篇幅。 */
function body(options: { visibleChars?: number; referenceChars?: number; practice?: string; concept?: string } = {}) {
  const visibleChars = options.visibleChars ?? 400;
  const filler = "核对来源并标注口径".repeat(Math.ceil(visibleChars / 8)).slice(0, visibleChars);
  const reference = "只判断已核实的事实，未核实的一律标注待确认。".repeat(Math.ceil((options.referenceChars ?? 0) / 22)).slice(0, options.referenceChars ?? 0);
  return [
    "## 引导问题\n为什么要把已核实和待核实分开说？",
    "## 回忆检查\n1. 什么算可核对的事实？",
    `## 概念\n${options.concept ?? "进度说明只写已核实事项，未核实事项单独标注。"}`,
    "## 示范\n先写已核实的一条，再写待核实的一条。",
    "## 边界\n不把未知说成已确认。",
    `## 练习\n写一句进度说明。${options.practice ?? ""}`,
    "## 迁移任务\n换一个场景再写一次。",
    filler ? `## 补充说明\n${filler}` : "",
    "---",
    `## 参考分析\n${reference || "只有已核对的事项可以作为确定依据。"}`,
    "## 自查\n每条依据是否有对象？",
    "## 记忆提示\n事实与判断分开。",
  ].filter(Boolean).join("\n\n");
}

function design(overrides: Record<string, unknown> = {}) {
  return {
    primary_concept: "进度说明",
    objective: "写出一句含已核实与待核实事项的进度说明",
    concepts_used: ["进度说明"],
    estimated_read_minutes: 1,
    estimated_practice_minutes: 8,
    exercise_rubric: [
      { title: "事实可核对", standard: "至少一条事实能追到来源。" },
      { title: "区分待核实事项", standard: "待核实事项单独标注，不冒充已确认。" },
    ],
    covers: [],
    ...overrides,
  };
}

const blueprint = { number: 1, topic: "进度说明：先写事实再写判断", goal: "写出进度说明", minutes: 8, kind: "lesson" as const };

// 8.1 工作量门：短课不再被十段骨架误杀，明显超载仍然失败。
test("an eight minute lesson with a long visible body still passes because the five minute overhead is allowed", () => {
  // 可见区约 1600 汉字 ≈ 4.6 分钟阅读 + 8 分钟练习 = 12.6 分钟，落在 8 分钟课节的 13 分钟上界内。
  const content = body({ visibleChars: 1500 });
  const ok = validateLessonDesign(design(), blueprint, content);
  assert.ok(ok.design_check.total_minutes <= 13, JSON.stringify(ok.design_check));
  assert.equal(ok.design_check.tolerance, 0.3);
  assert.ok(ok.design_check.tolerance_upper !== undefined && ok.design_check.tolerance_upper > 0.3);
});

test("an eight minute lesson that is clearly overloaded still fails", () => {
  assert.throws(
    () => validateLessonDesign(design({ estimated_practice_minutes: 20 }), blueprint, body({ visibleChars: 1690 })),
    (error: any) => error.statusCode === 422 && /minutes (?:is below|exceeds) .{0,40}for the blueprint/.test(error.message),
  );
});

test("reference analysis below the separator is not counted as first-pass reading", () => {
  const short = validateLessonDesign(design(), blueprint, body({ visibleChars: 400, referenceChars: 400 }));
  const long = validateLessonDesign(design(), blueprint, body({ visibleChars: 400, referenceChars: 4000 }));
  assert.equal(short.design_check.computed_read_minutes, long.design_check.computed_read_minutes);
  assert.equal(short.design_check.total_minutes, long.design_check.total_minutes);
  assert.equal(lessonRegions(body({ visibleChars: 400, referenceChars: 400 })).reference.length > 0, true);
  assert.equal(readingMinutes(lessonRegions(body({ visibleChars: 300 })).visible).minutes > 0, true);
});

// 8.2 主概念门：单字与「不在开头的子串」都不算概念。
test("a single character primary concept is rejected", () => {
  assert.throws(
    () => validateLessonDesign(design({ primary_concept: "的" }), blueprint, body()),
    (error: any) => error.statusCode === 422 && /at least two Chinese characters/.test(error.message),
  );
});

test("a primary concept outside the blueprint topic is rejected with a fixable reason", () => {
  assert.throws(
    () => validateLessonDesign(design({ primary_concept: "写作规范" }), blueprint, body()),
    (error: any) => error.statusCode === 422 && /is not part of the blueprint topic/.test(error.message),
  );
});

test("a two character concept at the topic head passes and an English word still counts", () => {
  const ok = validateLessonDesign(design(), blueprint, body());
  assert.equal(ok.primary_concept, "进度说明");
  const latin = validateLessonDesign(
    design({ primary_concept: "First" }),
    { ...blueprint, topic: "First steps in writing" },
    body(),
  );
  assert.equal(latin.primary_concept, "First");
});

// 4.6 B3：只重算显式等号两侧的纯数值表达式。
test("a percentage equality is compared as a ratio, not as a bare number", () => {
  // 真实语料：正文写「4/5 = 80%」，旧的字符类不含 %，被读成 0.8 vs 80 而误判致命。
  const result = lessonCodeGates("## 示范\n完成 4/5 项，即 4/5 = 80%。", "## 参考分析\n略");
  assert.equal(result.fatal.length, 0);
});

test("a numeric equality that does not add up is fatal", () => {
  const result = lessonCodeGates(body({ practice: "12 + 8 = 21，核对一下。" }), 8);
  assert.equal(result.fatal.length, 1);
  assert.match(result.fatal[0]!, /does not add up/);
});

test("dates, ranges and percentages are left unverified instead of failing", () => {
  const content = body({
    practice: "预算区间 2026-11-25 至 2026-12-01，完成率 80%，版本 1.23.1，单条预计 12 分钟。",
  });
  const result = lessonCodeGates(content, 8);
  assert.deepEqual(result.fatal, []);
  assert.deepEqual(result.repairable, []);
});

// 4.7 B4：选项去重、正确项恰好一个、答案键必须落在选项内。
test("duplicate choice options are repairable", () => {
  const content = body({ practice: "请选择一项。\nA．只写已核实事实\nB．只写待核实事项\nC．只写已核实事实" });
  const result = lessonCodeGates(content, 8);
  assert.equal(result.fatal.length, 0);
  assert.ok(result.repairable.some(issue => /duplicates/.test(issue)), JSON.stringify(result));
});

test("a single-correct multiple choice lesson passes, but a multi-answer key is repairable", () => {
  const options = "\nA．只写已核实事实\nB．只写待核实事项\nC．把未知写成已确认";
  const pass = lessonCodeGates(body({ practice: options }), 8);
  assert.deepEqual(pass.fatal, []);
  // 参考分析没有答案键时，答案一致性标为未核验而不是判失败。
  assert.ok(pass.unverified.some(entry => entry.startsWith("choice:") || entry.startsWith("choice:no_answer_key")));
  const content = body({ practice: options }).replace("## 参考分析\n", "## 参考分析\n答案：A、B。");
  const violated = lessonCodeGates(content, 8);
  assert.equal(violated.fatal.length, 0);
  assert.ok(violated.repairable.some(issue => /exactly one/.test(issue)), JSON.stringify(violated));
});

// 4.8 B5：否定式题干一律改写为正向。
test("a negative exercise stem is repairable", () => {
  const result = lessonCodeGates(body({ practice: "以下哪项不属于已核实事实？" }), 8);
  assert.equal(result.fatal.length, 0);
  assert.ok(result.repairable.some(issue => /negative form/.test(issue)), JSON.stringify(result));
});

// 4.9 B6：连续 ≥12 字的判定句出现在可见区即判泄漏，概念段换说法则不算。
test("a decisive sentence copied into the visible body is repairable", () => {
  // 口径：整句答案（16 字以上）搬进正文才算泄漏。参考分析里那句 22 字判定被整句抄进概念段。
  const leak = "只判断已核实的事实，未核实的一律标注待确认";
  const result = lessonCodeGates(body({ referenceChars: 60, concept: `判断标准是：${leak}。` }), 8);
  assert.equal(result.fatal.length, 0);
  assert.ok(result.repairable.some(issue => /repeats a decisive sentence/.test(issue)), JSON.stringify(result));
});

test("15 字以内的原则句即使与参考分析重合也不判泄漏", () => {
  // 窗口 12 时「只有已核对的事项可以作为确定依据」（15 字）被当成泄漏，B 课第 6 节因此报废。
  const result = lessonCodeGates(body({ concept: "判断标准是：只有已核对的事项可以作为确定依据。" }), 8);
  assert.ok(!result.repairable.some(issue => /repeats a decisive sentence/.test(issue)), JSON.stringify(result));
});

test("restating the idea in different words above the separator is not a leak", () => {
  const result = lessonCodeGates(body({ concept: "先说核对过的，再说没核对的。" }), 8);
  assert.deepEqual(result.repairable, []);
});

// 5.1 C2：正文声明的分钟必须与蓝图对账。
test("a declared lesson length that contradicts the blueprint is fatal", () => {
  const result = lessonCodeGates(body({ practice: "本课共 20 分钟。" }), 8);
  assert.equal(result.fatal.length, 1);
  assert.match(result.fatal[0]!, /declares 20 minutes/);
  const ok = lessonCodeGates(body({ practice: "本课共 8 分钟。" }), 8);
  assert.deepEqual(ok.fatal, []);
});

test("per-section minutes that do not add up to the blueprint are fatal", () => {
  const content = [
    "## 引导问题（2 分钟）\n为什么要分开说？",
    "## 概念（3 分钟）\n只写已核实事项。",
    "## 练习（10 分钟）\n写一句进度说明。",
    "## 迁移任务（2 分钟）\n换个场景。",
    "---",
    "## 参考分析\n只有已核对的事项可以作为确定依据。",
  ].join("\n\n");
  const result = lessonCodeGates(content, 8);
  assert.ok(result.fatal.some(issue => /section minutes add up to 17/.test(issue)), JSON.stringify(result.fatal));
});

// 5.2 C6：课节草稿被 max_tokens 截断时直接拒稿。
test("a truncated lesson draft is rejected before any parse", () => {
  const work = { kind: "lesson_draft", input: { lesson: blueprint, sources: [] } } as unknown as LearningWork;
  assert.throws(
    () => validateLearningGeneration(
      { work, sources: [], quotes: [], sceneKey: "lighttick.lesson_draft" },
      { text: '{"content":"## 引导问题', finishReason: "length", provider: "fake", providerModel: "fake" },
    ),
    (error: any) => error.statusCode === 422 && /truncated/.test(error.message),
  );
});

test("找错类练习引用同一句不判泄漏，但留 unverified", () => {
  const leak = "只判断已核实的事实，未核实的一律标注待确认";
  const result = lessonCodeGates(body({ referenceChars: 60, practice: "找出下面这句的问题并改正。", concept: leak }), 8);
  assert.ok(!result.repairable.some(issue => /repeats a decisive sentence/.test(issue)), JSON.stringify(result));
  assert.ok(result.unverified.includes("leakage:skipped_for_correction_task"));
});

test("lettered facts repeated in a demonstration and classification are not choice options", () => {
  const facts = "A. 10项完成8项\nB. 剩2项联调\nC. 支付沙箱超时\nD. 借调1位同事";
  const content = body({ practice: "按进展和风险分类。\n" + facts }).replace("## 示范\n", "## 示范\n" + facts + "\n");
  assert.ok(!lessonCodeGates(content, 8).repairable.some(issue => /duplicates/.test(issue)));
});

test("choice groups can reuse options across questions without sharing an answer key", () => {
  const options = "A. 已核实\nB. 待核实";
  const content = body({ practice: "第1题：请选择一项\n" + options + "\n\n第2题：请选择一项\n" + options });
  assert.ok(!lessonCodeGates(content, 8).repairable.some(issue => /duplicates/.test(issue)));
});

test("an answer key that admits two possible answers is repairable", () => {
  const content = body({ referenceChars: 120 }).replace(
    "## 参考分析",
    "## 参考分析\n最稳妥的答案是只选第三句，但也可能有争议，如果允许团队作为责任人则第一句也算。",
  );
  const result = lessonCodeGates(content, 8);
  assert.ok(result.repairable.some(reason => reason.includes("leaves the exercise answer open")), JSON.stringify(result));
});

test("a decisive answer key passes without the ambiguity reason", () => {
  const content = body({ referenceChars: 120 }).replace(
    "## 参考分析",
    "## 参考分析\n标准答案：只选第三句，因为它同时写明了责任人和截止时间。",
  );
  const result = lessonCodeGates(content, 8);
  assert.ok(!result.repairable.some(reason => reason.includes("leaves the exercise answer open")), JSON.stringify(result));
});

test("a reference section with no answer or criterion is left unverified instead of failing", () => {
  const content = body({ referenceChars: 120 }).replace("## 参考分析", "## 参考分析\n先看句子有没有写清谁来做。");
  const result = lessonCodeGates(content, 8);
  assert.deepEqual(result.repairable, []);
  assert.ok(result.unverified.includes("answer_key:no_explicit_answer"));
});

// C4 示例人物来源（BG08 真实样本驱动）：示例人物必须来自给定材料或标注教学虚构。
test("an invented person in an example is repairable when absent from the given material", () => {
  const content = body().replace("## 示范\n", "## 示范\n王经理在评审会上确认了交付日期，李工随后补了排期。\n");
  const result = lessonCodeGates(content, 8, "给定材料：本周三的评审会纪要与需求单编号一致。");
  assert.ok(result.repairable.some(reason => /teaching fiction/.test(reason) && reason.includes("王经理")), JSON.stringify(result));
});

test("minutes followed by work does not name a person, but a later reference to 钟工 still counts", () => {
  const content = body().replace("## 示范\n", "## 示范\n练习三分钟工作汇报。\n");
  const sources = "给定材料：汇报结构为结论、依据和下一步。";
  assert.ok(!lessonCodeGates(content, 8, sources).repairable.some(reason => reason.includes("(钟工)")));

  const namedPerson = content.replace("练习三分钟工作汇报。", "练习三分钟工作汇报。钟工确认了截止日期。");
  assert.ok(lessonCodeGates(namedPerson, 8, sources).repairable.some(reason => reason.includes("(钟工)")));
});

test("a person that appears in the given material passes the invented facts check", () => {
  const content = body().replace("## 示范\n", "## 示范\n王经理在评审会上确认了交付日期。\n");
  const result = lessonCodeGates(content, 8, "给定材料：王经理确认的交付日期见评审会纪要。");
  assert.ok(!result.repairable.some(reason => /teaching fiction/.test(reason)), JSON.stringify(result));
});

test("an invented person labeled as teaching fiction at first mention passes", () => {
  const content = body().replace("## 示范\n", "## 示范\n（教学虚构人物）王经理在评审会上确认了交付日期。\n");
  const result = lessonCodeGates(content, 8, "给定材料：本周三的评审会纪要。");
  assert.ok(!result.repairable.some(reason => /teaching fiction/.test(reason)), JSON.stringify(result));
});

test("without given material the invented facts check is left unverified instead of failing", () => {
  const content = body().replace("## 示范\n", "## 示范\n王经理在评审会上确认了交付日期。\n");
  const result = lessonCodeGates(content, 8);
  assert.ok(!result.repairable.some(reason => /teaching fiction/.test(reason)), JSON.stringify(result));
  assert.ok(result.unverified.includes("invented_facts:no_sources_to_check"));
});

// P0-2：无资料来源的课节，模型如实返回空 references 不应被「请检查文本内容与长度。」打回；
// 只有存在已核对资料时才要求写 references。
test("a lesson with no sources may return empty references", () => {
  const work = { kind: "lesson_draft", input: { lesson: blueprint, sources: [] } } as unknown as LearningWork;
  const prepared = { work, sources: [], quotes: [], sceneKey: "lighttick.learning_lesson.v1", promptVersion: "test" } as any;
  const output = { text: JSON.stringify({ content: body({ visibleChars: 400 }), references: "", design: design() }), finishReason: "stop", provider: "fake", providerModel: "fake" };
  const draft = validateLearningGeneration(prepared, output) as Record<string, any>;
  assert.equal(draft.references, "");
});

test("a lesson with reviewed sources requires non-empty references", () => {
  const source = { digest: "d1", source: { id: "s1", title: "资料", text: "资料来源正文" }, content: "资料来源正文" };
  const work = { kind: "lesson_draft", input: { lesson: blueprint, sources: [source] } } as unknown as LearningWork;
  const prepared = { work, sources: [source], quotes: [], sceneKey: "lighttick.learning_lesson.v1", promptVersion: "test" } as any;
  const output = { text: JSON.stringify({ content: body({ visibleChars: 400 }), references: "", design: design() }), finishReason: "stop", provider: "fake", providerModel: "fake" };
  assert.throws(() => validateLearningGeneration(prepared, output), (error: any) => error.statusCode === 422 && /references must summarize/.test(error.message));
});
