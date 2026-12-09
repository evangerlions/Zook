import assert from "node:assert/strict";
import test from "node:test";
import { answerConsistencyIssues } from "../../src/modules/lighttick/learning/lesson-code-gates.ts";

/** 只有分隔线与参考分析对 B2 有意义；练习段仅用于让正文结构完整。 */
function lesson(reference: string) {
  return ["## 练习\n写一句进度说明。", "---", `## 参考分析\n${reference}`].join("\n\n");
}

// B2-1：单选题盲解与答案键不一致 → 判「答案键存疑」。
test("B2 flags a single-choice answer key that contradicts the blind solve", () => {
  const result = answerConsistencyIssues("选 C", lesson("答案：B。其余选项都不满足完成标准。"));
  assert.equal(result.comparable, true);
  assert.equal(result.suspect.length, 1);
  assert.match(result.suspect[0]!, /option C but the reference analysis keys B/);
});

// B2-2：盲解选中答案键 → 可比且一致，不产生任何修复目标。
test("B2 passes when the blind solve picks the keyed option", () => {
  assert.deepEqual(answerConsistencyIssues("答案是 B", lesson("答案：B。")), {
    comparable: true,
    suspect: [],
    unverified: [],
  });
});

// B2-3：数值题按等价口径比对（80% 与 0.8 等价），不一致才判存疑。
test("B2 compares numeric answers with percent equivalence", () => {
  assert.deepEqual(answerConsistencyIssues("答案是 80%", lesson("最终答案是 0.8。")), {
    comparable: true,
    suspect: [],
    unverified: [],
  });
  const mismatch = answerConsistencyIssues("答案是 35", lesson("答案：42。"));
  assert.equal(mismatch.comparable, true);
  assert.match(mismatch.suspect[0]!, /35 but the reference analysis gives 42/);
});

// B2-4：抽不出唯一答案就不比对、只留档——宁可不查，不可误杀。
test("B2 never judges what it cannot extract", () => {
  assert.deepEqual(answerConsistencyIssues("", lesson("答案：B。")).unverified, ["answer_consistency:no_solved_answer"]);
  assert.deepEqual(answerConsistencyIssues("这题选不出来", lesson("答案：B。")).unverified, ["answer_consistency:choice_not_comparable"]);
  // 一句出现多个数字（4/5 = 80%）认不出哪个是最终答案，跳过。
  const ambiguous = answerConsistencyIssues("答案是 0.8", lesson("计算结果为 4/5 = 80%。"));
  assert.equal(ambiguous.comparable, false);
  assert.deepEqual(ambiguous.unverified, ["answer_consistency:no_numeric_answer_key"]);
  // 开放题没有唯一数值结论，同样只留档。
  const open = answerConsistencyIssues("我认为应该先写事实。", lesson("判分口径：能否分清事实与判断。"));
  assert.equal(open.comparable, false);
  assert.deepEqual(open.unverified, ["answer_consistency:no_numeric_answer_key"]);
});

// B2-5：盲解自己含糊（点名多个选项）时不比对，避免拿噪声否决答案键。
test("B2 refuses to compare an ambiguous blind solve answer", () => {
  const result = answerConsistencyIssues("可能选 A 也可能选 B", lesson("答案：A。"));
  assert.equal(result.comparable, false);
  assert.deepEqual(result.unverified, ["answer_consistency:choice_not_comparable"]);
});
