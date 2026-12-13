import type { LightTickOwner } from "../lighttick.types.ts";
import type { NativeLearningService } from "./native-learning.service.ts";
import { fail, integer, keys, object, text } from "./native-learning.validation.ts";

/**
 * 课程目标先行（AINovel 借鉴批次 3：对话式共创 → 一问一答目标确认）。
 *
 * `course_outcomes` 场景产出目标草案（2–5 条带 Bloom 双维标注的可观察结果），
 * 每条目标拆成一个提问逐项确认（adopt / edit / drop），答案按序落 transcript；
 * 全部答完才 status=confirmed，此时才允许生成大纲——「未确认目标不生成大纲」。
 * 确认记录可回放：transcript 原样保留每一问的决定与结果。
 *
 * F5（课数不再被 weeks × sessions 反向钉死）：目标先行后课数由目标范围决定
 * （lesson band 2..容量），weeks×sessions 只约束节奏与容量；目标装不下就整条
 * 缩范围（scoped_out 留痕），不缩标题、不缩可观察目标。
 */

export const BLOOM_PROCESS = ["remember", "understand", "apply", "analyze", "evaluate", "create"] as const;
export const BLOOM_KNOWLEDGE = ["factual", "conceptual", "procedural", "metacognitive"] as const;
export const OUTCOME_DECISIONS = ["adopt", "edit", "drop"] as const;

export interface CourseOutcomeItem {
  statement: string;
  bloom_process: (typeof BLOOM_PROCESS)[number];
  bloom_knowledge: (typeof BLOOM_KNOWLEDGE)[number];
}

export interface CourseOutcomeAnswerRecord {
  n: number;
  decision: (typeof OUTCOME_DECISIONS)[number];
  /** 采纳=原句；修改=改后句；删除=原句留档（结果置空）。 */
  statement: string;
  at: string;
}

export interface CourseOutcomesRecord extends LightTickOwner {
  routeId: string;
  revision: number;
  audience: string;
  prerequisites: string;
  outcomes: CourseOutcomeItem[];
  answers: CourseOutcomeAnswerRecord[];
  status: "draft" | "confirmed";
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
}

export const COURSE_OUTCOMES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["audience", "prerequisites", "outcomes"],
  properties: {
    audience: { type: "string", maxLength: 500 },
    prerequisites: { type: "string", maxLength: 1000 },
    outcomes: {
      type: "array", minItems: 2, maxItems: 5,
      items: {
        type: "object", additionalProperties: false,
        required: ["statement", "bloom_process", "bloom_knowledge"],
        properties: {
          statement: { type: "string", minLength: 1, maxLength: 400 },
          bloom_process: { type: "string", enum: [...BLOOM_PROCESS] },
          bloom_knowledge: { type: "string", enum: [...BLOOM_KNOWLEDGE] },
        },
      },
    },
  },
};

function outcomeItem(value: unknown, index: number): CourseOutcomeItem {
  const item = object(value);
  keys(item, ["statement", "bloom_process", "bloom_knowledge"]);
  const statement = text(item.statement, 400, true);
  const bloom_process = text(item.bloom_process, 32, true);
  const bloom_knowledge = text(item.bloom_knowledge, 32, true);
  if (!BLOOM_PROCESS.includes(bloom_process as never)) fail(422, `Outcome ${index + 1} has an unknown bloom_process.`);
  if (!BLOOM_KNOWLEDGE.includes(bloom_knowledge as never)) fail(422, `Outcome ${index + 1} has an unknown bloom_knowledge.`);
  return { statement, bloom_process: bloom_process as CourseOutcomeItem["bloom_process"], bloom_knowledge: bloom_knowledge as CourseOutcomeItem["bloom_knowledge"] };
}

export function courseOutcomesOutput(raw: unknown) {
  const value = object(raw);
  keys(value, ["audience", "prerequisites", "outcomes"]);
  const outcomes = value.outcomes;
  if (!Array.isArray(outcomes) || outcomes.length < 2 || outcomes.length > 5)
    fail(422, "Course outcomes must hold two to five entries.");
  return {
    audience: text(value.audience, 500, true),
    prerequisites: text(value.prerequisites ?? "", 1000),
    outcomes: outcomes.map(outcomeItem),
  };
}

export function courseOutcomesDraft(input: unknown) {
  const value = object(input);
  keys(value, ["audience", "prerequisites", "outcomes"]);
  const outcomes = value.outcomes;
  if (!Array.isArray(outcomes) || outcomes.length < 2 || outcomes.length > 5)
    fail(422, "Course outcomes must hold two to five entries.");
  return {
    audience: text(value.audience ?? "", 500),
    prerequisites: text(value.prerequisites ?? "", 1000),
    outcomes: outcomes.map(outcomeItem),
  };
}

export function outcomeQuestion(index: number, outcome: CourseOutcomeItem) {
  return `目标 ${index + 1}：${outcome.statement}\n这是你想在这门课达成的结果吗？可以采纳、修改或删除。`;
}

/** 逐条答案落定后的最终目标集：采纳=原句，修改=改后句，删除=整条移除。 */
export function resolvedOutcomes(record: CourseOutcomesRecord): CourseOutcomeItem[] {
  return record.outcomes
    .map((outcome, index) => {
      const answer = record.answers.find(a => a.n === index + 1);
      if (!answer) return outcome;
      if (answer.decision === "drop") return null;
      if (answer.decision === "edit") return { ...outcome, statement: answer.statement };
      return outcome;
    })
    .filter((outcome): outcome is CourseOutcomeItem => outcome !== null);
}

export class CourseOutcomesService {
  constructor(readonly native: NativeLearningService) {}

  data(record: CourseOutcomesRecord | null | undefined) {
    const outcomes = record?.outcomes ?? [];
    return {
      status: record?.status ?? "absent",
      revision: record?.revision ?? 0,
      audience: record?.audience ?? "",
      prerequisites: record?.prerequisites ?? "",
      outcomes,
      questions: outcomes.map((outcome, index) => {
        const answer = record!.answers.find(a => a.n === index + 1);
        return {
          n: index + 1,
          question: outcomeQuestion(index, outcome),
          outcome,
          answered: !!answer,
          decision: answer?.decision ?? null,
          result: answer ? (answer.decision === "drop" ? null : { ...outcome, statement: answer.statement }) : outcome,
        };
      }),
      transcript: record?.answers ?? [],
      confirmed_at: record?.confirmedAt ?? null,
      updated_at: record?.updatedAt ?? null,
    };
  }

  // 目标先行允许挂在客户端预分配、尚未建课的 route_id 上（目标确认先于建课），
  // 因此只校验标识格式，不查路由存在性。
  private routeId(routeId: string) {
    const id = text(routeId, 75, true);
    if (!/^plan-[a-zA-Z0-9-]+$/.test(id)) fail(422, "Invalid formal course route identity.");
    return id;
  }

  async read(o: LightTickOwner, routeId: string) {
    const id = this.routeId(routeId);
    return this.native.repository.transaction(o, async () => {
      return this.data(await this.native.repository.getCourseOutcomes(o, id));
    });
  }

  async saveDraft(o: LightTickOwner, routeId: string, b: Record<string, unknown>, key: string, authorize: () => Promise<void>) {
    const id = this.routeId(routeId);
    keys(b, ["base_revision", "audience", "prerequisites", "outcomes"]);
    const base = integer(b.base_revision, 0, 2147483646),
      draft = courseOutcomesDraft({ audience: b.audience, prerequisites: b.prerequisites, outcomes: b.outcomes });
    return this.native.command(o, key, "course-outcomes", "outcome-" + id, b, async () => {
      const record = await this.native.repository.getCourseOutcomes(o, id);
      if ((record?.revision ?? 0) !== base) fail(409, "Course outcomes changed; preserve and compare the draft.");
      if (record && (record.answers.length > 0 || record.status === "confirmed"))
        fail(409, "Outcome confirmation already started; the draft can no longer be replaced.");
      const now = this.native.clock().toISOString();
      const saved = await this.native.repository.saveCourseOutcomes({
        ...o, routeId: id, revision: base + 1,
        audience: draft.audience, prerequisites: draft.prerequisites, outcomes: draft.outcomes,
        answers: [], status: "draft",
        createdAt: record?.createdAt ?? now, updatedAt: now, confirmedAt: null,
      });
      return this.data(saved);
    }, authorize);
  }

  async answer(o: LightTickOwner, routeId: string, b: Record<string, unknown>, key: string, authorize: () => Promise<void>) {
    const id = this.routeId(routeId);
    keys(b, ["n", "decision", "statement"]);
    const n = integer(b.n, 1, 5), decision = text(b.decision, 8, true);
    if (!OUTCOME_DECISIONS.includes(decision as never)) fail(422, "Unknown outcome decision.");
    const statement = decision === "edit" ? text(b.statement, 400, true) : "";
    return this.native.command(o, key, "course-outcome-answer", "outcome-" + id, b, async () => {
      const record = await this.native.repository.getCourseOutcomes(o, id);
      if (!record) fail(404, "Course outcomes were not drafted yet.");
      if (record.status === "confirmed") fail(409, "Course outcomes are already confirmed.");
      if (n > record.outcomes.length) fail(422, "This question is not part of the outcomes draft.");
      if (record.answers.some(a => a.n === n)) fail(409, "This outcome question was already answered.");
      const answers = [...record.answers, {
        n, decision: decision as CourseOutcomeAnswerRecord["decision"],
        statement: decision === "edit" ? statement : record.outcomes[n - 1]!.statement,
        at: this.native.clock().toISOString(),
      }].sort((a, b2) => a.n - b2.n);
      const done = answers.length === record.outcomes.length;
      const saved = await this.native.repository.saveCourseOutcomes({
        ...record, answers, revision: record.revision + 1, updatedAt: answers.at(-1)!.at,
        status: done ? "confirmed" : "draft", confirmedAt: done ? answers.at(-1)!.at : null,
      });
      return this.data(saved);
    }, authorize);
  }
}
