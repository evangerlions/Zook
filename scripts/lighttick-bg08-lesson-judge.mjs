#!/usr/bin/env node
/**
 * BG08：对 BG07 逐课腿产出的**真实课节**做分维度质量评估。
 *
 * 立论：不拿「文本相同」或「schema 合格」当质量通过。这里固定事实（brief、蓝图、来源）后，
 * 让模型只在三个互不替代的维度上给分并给理由：
 *   1) 可执行性 executable —— 练习能否只靠本节正文 + 给定材料完成；答案是否唯一/可判。
 *   2) 教学结构 structure —— 十段是否真的把目标拆成可学步骤，示例是否递进，练习是否对齐目标。
 *   3) 引用准确性 citations —— references 是否与所给来源一致、有无编造事实或数字。
 * 评审模型与生成模型同源（qwen3.7-plus），自偏好风险如实记录，分数只作机器参考，不替代真人验收。
 *
 * 用法：node --env-file-if-exists=.env.local scripts/lighttick-bg08-lesson-judge.mjs
 * 输入：docs/verification/lighttick-browser-bg08-2026-12-06/lesson.json（BG07 真实产物）
 * 输出：同目录 judge.json
 */
import { readFileSync, writeFileSync } from "node:fs";

const DIR = process.env.BG08_DIR ?? "/Volumes/肖豪/project/plan/docs/verification/lighttick-browser-bg08-2026-12-06";
const GATEWAY = process.env.BG08_GATEWAY ?? "http://127.0.0.1:8099/v1";
const artifact = JSON.parse(readFileSync(`${DIR}/${process.env.BG08_INPUT ?? "lesson.json"}`, "utf8"));
const { brief, lesson, output, sources } = artifact;

const RUBRIC = {
  version: "bg08-v1-2026-12-06",
  dimensions: {
    executable: { scale: "1-5", anchors: { "1": "练习在本节内无法完成或答案不唯一", "3": "能完成但需额外知识或判分靠主观", "5": "只靠本节正文与给定材料即可完成，答案可判定" } },
    structure: { scale: "1-5", anchors: { "1": "段落齐但目标与练习脱节", "3": "顺序合理但示例未递进", "5": "目标→概念→示范→练习逐级收束，示例可照做" } },
    citations: { scale: "1-5", anchors: { "1": "引用/事实与来源冲突或凭空编造", "3": "未编造但引用与来源关系松散", "5": "每条引用都能对回给定来源，未引入外部事实" } },
  },
};

const prompt = `You are grading ONE lesson draft produced by a local personal model. Judge only what the draft itself shows.
Do NOT reward matching a reference text; do NOT pass a draft just because its schema is valid.

FIXED FACTS (do not assume anything beyond these):
BRIEF=${JSON.stringify(brief)}
BLUEPRINT_LESSON=${JSON.stringify(lesson)}
GIVEN_SOURCES=${JSON.stringify(sources)}
DRAFT_CONTENT:
${output.content}
DRAFT_REFERENCES=${JSON.stringify(output.references)}
DRAFT_DESIGN=${JSON.stringify(output.design)}
SOLVABILITY_WAS_SKIPPED=${output.solvability_skipped === true}

RUBRIC=${JSON.stringify(RUBRIC)}

Score each dimension 1-5 with at least two concrete reasons quoting short spans of the draft, list flags (e.g. "exercise_answer_revealed", "missing_worked_step", "citation_not_in_sources", "fabricated_number"), and answer:
- Can a learner who reads only this lesson finish the exercise? Explain with the exact exercise demand.
- Does the draft invent facts absent from GIVEN_SOURCES? Quote them.
Return ONE JSON object exactly:
{"executable":{"score":n,"reasons":["",""],"flags":[""]},"structure":{"score":n,"reasons":["",""],"flags":[""]},"citations":{"score":n,"reasons":["",""],"flags":[""]},"exercise_answerable":true|false,"invented_facts":[""],"verdict":"pass|fail","summary":""}`;

const response = await fetch(GATEWAY + "/chat/completions", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    model: process.env.BG08_MODEL ?? "qwen3.7-plus",
    messages: [
      { role: "system", content: "You are a strict instructional-design reviewer. Return one JSON object only. Never fabricate evidence; quote the draft." },
      { role: "user", content: prompt },
    ],
    temperature: 0.2, max_tokens: 2600, stream: false,
  }),
});
const payload = await response.json();
if (!response.ok) throw new Error("judge call failed: " + JSON.stringify(payload).slice(0, 300));
const text = payload.choices?.[0]?.message?.content ?? "";
const parsed = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, ""));

const scores = { executable: parsed.executable?.score, structure: parsed.structure?.score, citations: parsed.citations?.score };
const average = Object.values(scores).reduce((sum, value) => sum + (Number(value) || 0), 0) / 3;
const result = {
  at: new Date().toISOString(), rubric: RUBRIC.version, work_id: artifact.work_id, route_id: artifact.route_id,
  content_version: artifact.content_version, content_chars: String(output.content).length,
  solvability_skipped: output.solvability_skipped === true,
  judge_model: process.env.BG08_MODEL ?? "qwen3.7-plus", judge_same_family_as_generator: true,
  scores, average: Number(average.toFixed(2)), verdict: parsed.verdict,
  exercise_answerable: parsed.exercise_answerable, invented_facts: parsed.invented_facts ?? [],
  dimensions: { executable: parsed.executable, structure: parsed.structure, citations: parsed.citations },
  summary: parsed.summary, raw_response_chars: text.length,
};
writeFileSync(`${DIR}/${process.env.BG08_OUTPUT ?? "judge.json"}`, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ scores, average: result.average, verdict: result.verdict, invented: result.invented_facts.length, flags: Object.values(result.dimensions).flatMap(d => d?.flags ?? []) }, null, 2));
