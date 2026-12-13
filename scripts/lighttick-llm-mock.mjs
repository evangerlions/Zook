import { createServer } from "node:http";

/**
 * 本地 OpenAI 兼容上游 mock（默认 127.0.0.1:8091）。
 *
 * 为什么需要它：本机 `zook_app_configs.common.llm_service` 把 bailian provider 指向
 * `http://127.0.0.1:8091/v1`（apiKey=mock-key），但该端口默认没有进程监听，于是
 * `lighttick.ai.run` 全部以 `LLM_PROVIDER_REQUEST_FAILED` 失败并走 facts_only 兜底。
 * 这个 mock 只负责把「模型成功返回」这一条链路打通，用于验证：
 *   worker -> LLM 调用 -> 输出校验 -> insights 落库 -> 复盘接口返回
 * 它不验证模型质量，也不代表真实 provider 可用。
 *
 * 场景判定依据是请求里的 OUTPUT_JSON_SCHEMA / 提示词特征，返回值必须能通过
 * Zook 侧校验（validateReviewOutput 要求 insights 为字符串数组，recommendations 按
 * 合同 oneOf[string, object] 两种都接受；courseDocument 要求课时条数与周次*频次一致、
 * 至少一个 review）。
 *
 * 覆盖场景：review（日/周/月复盘）、plan（AI 计划，含 steps）、coach、change_proposal、
 * learning_route（AI 课程大纲）、learning_lesson（AI 课时正文）、reading_guide（阅读中文导读）、
 * reading_discovery（AI 找文章筛选）。另提供 /v1/tools/search 搜索上游 mock。
 *
 * 环境变量：
 *   LIGHTTICK_LLM_MOCK_PORT            监听端口，默认 8091
 *   LIGHTTICK_LLM_MOCK_MODE            ok（默认）| fail（一律 500，用于验证降级路径）
 *   LIGHTTICK_LLM_MOCK_RECOMMENDATIONS mixed（默认）| string | object
 *                                      复盘建议的返回形态。默认 mixed 最接近真实模型
 *                                      （会混着给字符串和对象），同时覆盖合同的两支。
 */

const port = Number(process.env.LIGHTTICK_LLM_MOCK_PORT ?? 8091);
const mode = process.env.LIGHTTICK_LLM_MOCK_MODE ?? "ok";
const publicReadingFixtures = process.argv.includes("--public-reading-fixtures");
const recommendationShape = process.env.LIGHTTICK_LLM_MOCK_RECOMMENDATIONS ?? "mixed";
// 响应延迟（毫秒）：用于验证等待/超时退路。设为高于该工种超时预算即可触发服务端 LEARNING_TIMEOUT。
const delayMs = Number(process.env.LIGHTTICK_LLM_MOCK_DELAY_MS ?? 0);
let requestCount = 0;

const PUBLIC_READING_FIXTURES = [
  {
    title: "Go 并发模式：流水线与取消（联调样例）",
    url: "https://go.dev/blog/pipelines",
    snippet: "Go 官方博客用代码示例介绍并发流水线、扇入和扇出，以及如何取消流水线。",
    date: "2014-03-13",
  },
  {
    title: "Swift 6.2 发布（联调样例）",
    url: "https://www.swift.org/blog/swift-6.2-released/",
    snippet: "Swift 官方博客介绍 6.2 版本的并发改进、性能优化与开发工具。",
    date: "2025-09-15",
  },
];

const SOCIAL_READING_FIXTURES = [
  { title: "Loneliness and Social Connections（联调样例）", url: "https://ourworldindata.org/social-connections-and-loneliness",
    snippet: "以跨国数据和研究讨论社会联系、孤独感和幸福感之间的关系。", date: null },
  { title: "Happiness and Life Satisfaction（联调样例）", url: "https://ourworldindata.org/happiness-and-life-satisfaction",
    snippet: "用跨国调查分析影响生活满意度的因素，以及测量幸福感的局限。", date: null },
];

const STRING_RECOMMENDATIONS = [
  "下一周期只排 1 个必须完成的关键任务，降低同日多任务的切换成本。",
  "若某项任务连续两次跳过，先把它拆成 15 分钟以内的最小步骤再排期。",
];

const OBJECT_RECOMMENDATIONS = [
  {
    title: "下一周期只排 1 个必须完成的关键任务",
    detail: "同日多任务导致切换成本上升，先收敛到一件。",
    // action 在界面上按「做法：…」原样展示，所以这里给自然语言而不是内部代码
    action: "把下周的关键任务收敛到一件，其余降为可选项",
    evidence: { basis: "skipped_tasks", count: 1 },
  },
  {
    title: "连续两次跳过的任务先拆成 15 分钟最小步骤",
    detail: "未拆解的任务更容易被整体跳过。",
    action: "先拆出 15 分钟能做完的第一步，再排期",
    proposed_tasks: [{ title: "把任务拆成 15 分钟以内的第一步", estimated_minutes: 15 }],
  },
];

const REVIEW_RECOMMENDATIONS = {
  string: STRING_RECOMMENDATIONS,
  object: OBJECT_RECOMMENDATIONS,
  mixed: [STRING_RECOMMENDATIONS[0], OBJECT_RECOMMENDATIONS[1]],
};

const REVIEW_OUTPUT = {
  insights: [
    "本次窗口内有 1 个任务完成、1 个任务跳过，执行有真实落地。",
    "跳过发生在第二项任务，未看到对应的替代动作记录。",
  ],
  recommendations:
    REVIEW_RECOMMENDATIONS[recommendationShape] ?? REVIEW_RECOMMENDATIONS.mixed,
};

const COACH_OUTPUT = {
  message: "已看到你当前的计划与执行记录。建议先把今天唯一的关键任务做完，再决定是否加量。",
};

const LESSON_MINUTES_FALLBACK = 30;

/** 与正文实质门同口径：可见区至少 max(300, 分钟 × 40) 个汉字，长课（≥20 分钟）× 45；不足时补真实教学段，而不是拉长练习。 */
const TEACHING_PARAGRAPHS = [
  "把动作拆成三步：先确认今天要产出的结果，再挑一个十分钟内能完成的起点，最后在结束后补上时间与感受。",
  "如果中途被打断，不必从头再来，回到被打断的那一步继续，并把中断原因记在当天的记录里。",
  "状态好的时候也先完成最小动作，再决定是否加量；状态差的时候只做第一步也算完成。",
  "每次练习都留下可复查的痕迹，例如开始时间、结束时间、实际动作和一句可以复用的经验。",
  "回看记录时先找事实，再看判断；事实能追到来源，判断才站得住。",
  "把同一时段固定下来，让开始动作变成默认反应，减少每次重新决定的消耗。",
];
const cjkCount = (value) => (value.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) ?? []).length;
function teachingPaddingCjk(targetCjk) {
  if (targetCjk <= 0) return "";
  const out = [];
  let total = 0;
  while (total < targetCjk) {
    for (const paragraph of TEACHING_PARAGRAPHS) {
      out.push(paragraph);
      total += cjkCount(paragraph);
      if (total >= targetCjk) break;
    }
  }
  return out.join("\n\n");
}

/** 与后端 readingMinutes 同口径，保证 design 的练习分钟能与正文阅读分钟相加后正好落在蓝图预算上。 */
function readingMinutesFor(content) {
  const cjk = (content.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const latin = (content.replace(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g, " ")
    .match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length;
  return Math.round((cjk / 350 + latin / 200) * 10) / 10;
}

function lessonInputFrom(prompt) {
  const marker = prompt.lastIndexOf("INPUT_JSON=");
  if (marker < 0) return {};
  try {
    return JSON.parse(prompt.slice(marker + "INPUT_JSON=".length));
  } catch {
    return {};
  }
}

function primaryConceptFor(topic) {
  const head = topic.split(/[：:，,。；;（(、]/)[0].trim();
  if ((head.match(/[\u4e00-\u9fff]/g) ?? []).length >= 2) return head;
  return topic.slice(0, Math.min(6, topic.length));
}

/** 十段正文 + design 块：满足设计质量门、代码门与工作量门，供本地验收使用。
 *  段落顺序与 learning_lesson 提示词合同一致：引导问题→回忆检查→概念→示范→边界→练习→迁移任务，
 *  分隔线之后才是参考分析→自查→记忆提示（迁移任务属于可见区教学内容，不在参考区）。
 *  可见区字数按正文实质门补足：长课（≥20 分钟）45 字/分钟，其余 40 字/分钟，最低 300 字，
 *  另加 80 字缓冲，避免标题与段落拼接的舍入把课节压在门槛线上（acceptance 2026-12-08 T2）。 */
function lessonFor(prompt) {
  const input = lessonInputFrom(prompt);
  const blueprint = input.lesson ?? {};
  const topic = String(blueprint.topic ?? "最小可行练习");
  const minutes = Number(blueprint.minutes) || LESSON_MINUTES_FALLBACK;
  const concept = primaryConceptFor(topic);
  const isReview = blueprint.kind === "review";

  const visibleBase = `## 引导问题
围绕「${concept}」，这次练习真正想解决的问题是什么？只写一句，不要展开。

## 回忆检查
先用一分钟回想上一节的核心动作：先做出最小动作，再决定是否加量。想不起来就回到上一节的示范段。

## 概念
${concept}：把动作拆到十分钟内可以完成，先拿到一次真实反馈。
开始的门槛越低，越容易拿到一次真实反馈。

## 示范
打开材料，设定十分钟计时，只做一个动作，结束后立刻写一行记录。

## 边界
不做超出十分钟的部分；状态差时只做开场那一步，也算完成。
不要在同一个时段里同时开两件事。

## 练习
用十分钟完成一次最小练习，并记录起止时间与当时的感受。

## 迁移任务
把这套最小启动动作迁移到明天的一项真实任务，写下一句可检查的产出。`;
  // 正文实质门只看可见区汉字；按蓝图分钟补足，避免合成课在 422 上先死掉。
  const floor = Math.max(300, Math.round(minutes * (minutes >= 20 ? 45 : 40)) + 80);
  const extra = teachingPaddingCjk(floor - cjkCount(visibleBase));
  const visible = extra ? visibleBase.replace("## 边界", `${extra}\n\n## 边界`) : visibleBase;
  const reference = `## 参考分析
一段合格的记录应当同时出现实际动作与起止时间。
若只有安排没有动作，本次练习按未完成处理。
把可复用的那条经验改写成一句话，留到下一节迁移任务使用。

## 自查
产出一段可回看的记录，且写明了下次怎么开始。
若记录里只有计划没有实际动作，本次练习不算完成。

## 记忆提示
先开始，再判断要不要加量。`;
  const content = `${visible}
---
${reference}`;
  const read = readingMinutesFor(visible);
  const practice = Math.max(0, Math.min(240, Math.round(minutes - read)));
  return {
    content,
    references: "本次课时未引用外部来源，只使用课程大纲中已确认的目标与练习设计。",
    design: {
      primary_concept: concept,
      objective: "完成一次最小练习，并写出一行可核对的记录。",
      concepts_used: [concept, "最小可行练习"],
      estimated_read_minutes: Math.max(1, Math.round(read)),
      estimated_practice_minutes: practice,
      exercise_rubric: [
        { title: "动作完成", standard: "记录里出现了实际做过的动作，而不是只写计划。" },
        { title: "时间可核对", standard: "记录写明了开始与结束时间，能据此判断练习时长。" },
        { title: "下次可复用", standard: "写出一句下次可以直接照做的启动动作。" },
      ],
      covers: isReview ? [Math.max(1, (Number(blueprint.number) || 2) - 1)] : [],
    },
  };
}

const SOLVABILITY_OUTPUT = {
  answerable: true,
  missing_conditions: [],
  expected_points: ["写出实际动作", "写明起止时间", "给出一句下次可复用的启动动作"],
  confidence: 0.9,
};

function inputJsonFrom(prompt) {
  const marker = "INPUT_JSON=";
  const at = prompt.lastIndexOf(marker);
  if (at < 0) return {};
  try {
    return JSON.parse(prompt.slice(at + marker.length));
  } catch {
    return {};
  }
}

function classify(prompt) {
  if (prompt.includes("Curate web search results")) return "reading_discovery";
  if (prompt.includes('"answerable"') && prompt.includes('"expected_points"')) return "lesson_solvability";
  // 课内家教：TUTOR_SCHEMA 的四个必填字段，必须排在通用 coach 分支之前。
  if (prompt.includes('"answer_quote"') && prompt.includes('"next_step"')) return "learning_tutor";
  if (prompt.includes("Draft one complete lesson")) return "learning_lesson";
  if (prompt.includes("Draft a formal curriculum document")) return "learning_route";
  // 一句话填表：输出八字段 brief（可为 null），与 course_brief 的 schema 同名字段。
  if (prompt.includes('"lesson_count"') && prompt.includes('"sessions"')) return "brief_intake";
  if (prompt.includes('"checks"') && prompt.includes('"criterion_id"')) return "learning_practice_review";
  if (prompt.includes('"core_points"') && prompt.includes('"application_questions"')) return "reading_guide";
  if (prompt.includes("Translate one English article passage")) return "reading_translation";
  if (prompt.includes('"insights"')) return "review";
  // 变更提案的上下文里也带 tasks/estimated_minutes；必须先按 diff+impact 判定，
  // 否则会被计划分支截走，返回 tasks 形状，提案校验必然失败。
  if (prompt.includes('"diff"') && prompt.includes('"impact"')) return "change_proposal";
  // 下周建议：schema 里 decision+evidence_ids 同现，必须先于计划分支（计划上下文也带 tasks/estimated_minutes）。
  if (prompt.includes('"decision"') && prompt.includes('"evidence_ids"')) return "next_week_advice";
  if (prompt.includes('"tasks"') && prompt.includes('"estimated_minutes"')) return "plan";
  return "coach";
}

/**
 * 导读输出故意固定声称 basis=full_text。
 * 这样只有摘要的文章在验收里能真正走到「服务端把依据纠正成 summary」这一步，
 * 而不是靠 mock 配合演一遍正确结果。language_notes 留空也是真实情况的一种（中文文章无需解释）。
 */
const READING_GUIDE_OUTPUT = {
  basis: "full_text",
  core_points: [
    "作者把「复习间隔」排在「总学习时长」之前，认为间隔安排不当会抵消时长投入。",
    "文章用一次小样本自测说明：分散复习的即时正确率更低，但一周后的保留率更高。",
    "作者提醒即时正确率不能作为学懂的依据，它只反映短期熟悉度。",
  ],
  evidence_limits: [
    "自测样本只有 12 人且都是在校学生，不能外推到其他人群。",
    "文章没有给出复习间隔的具体数值，只做了「分散优于集中」的方向性判断。",
  ],
  language_notes: [],
  application_questions: [
    "你最近一次复习是在学完之后多久？",
    "你判断「学懂了」的依据是即时正确率，还是过几天还能讲出来？",
  ],
};

/**
 * 课程大纲必须通过 courseDocument 校验：lessons.length 等于 weeks*sessions（self_paced 时等于
 * lesson_count）、number 连续、requires 只指向更早的课时、至少含一个 review。
 * 所以这里按 brief 里真实的周次/频次生成，而不是写死条数。
 */
function courseDocumentFor(prompt) {
  const weeks = Number((prompt.match(/"weeks"\s*:\s*(\d+)/) ?? [])[1] ?? 1);
  const sessions = Number((prompt.match(/"sessions"\s*:\s*(\d+)/) ?? [])[1] ?? 2);
  const perLesson = Number((prompt.match(/"minutes"\s*:\s*(\d+)/) ?? [])[1] ?? 30);
  const lessonCount = Number((prompt.match(/"lesson_count"\s*:\s*(\d+)/) ?? [])[1] ?? 0);
  const isSuggestedCount = /"min_lesson_count"\s*:/.test(prompt);
  const count = Math.max(2, Math.min(lessonCount || (isSuggestedCount ? 4 : weeks * sessions), 364));
  const minutes = Math.max(5, Math.min(perLesson, 30));
  const lessons = Array.from({ length: count }, (_, index) => {
    const number = index + 1;
    const isReview = number === count;
    return {
      number,
      topic: isReview ? "复盘与巩固" : `第 ${number} 次最小练习`,
      goal: isReview ? "回看全部练习记录并写出下一步" : "完成一次可检查的最小练习",
      exercise: isReview ? "逐条回看记录，标出一个可复用的做法" : "做 10 分钟并写一行记录",
      assessment: isReview ? "写出一条下次可直接执行的做法" : "存在一段可回看的记录",
      minutes,
      stage: 1,
      kind: isReview ? "review" : "lesson",
      requires: number > 1 ? [number - 1] : [],
    };
  });
  return {
    prerequisites: "能稳定每周投入一次 30 分钟的练习时间，并愿意记录结果。",
    stages: [{ title: "起步与稳定", goal: "先把动作做出来，再谈优化。" }],
    lessons,
  };
}

/**
 * 汇报练习反馈必须覆盖冻结评分标准的四项，且只能用服务端给的分段 id（quote_id）取证；
 * met 必须有非空 quote_id。这里按四项标准各自的语义在分段里找证据：
 * 找到就判 met 并回该段 id，找不到就判 needs_revision（quote_id 为空）。
 * 「只有结论没有事实」的弱稿会停在 needs_revision，四项齐全的稿子才到 meets_standard。
 */
function practiceReviewFor(prompt) {
  const input = inputJsonFrom(prompt);
  const segments = Array.isArray(input.submission_segments)
    ? input.submission_segments.filter(segment => segment && typeof segment.quote === "string")
    : [];
  const pick = pattern => segments.find(segment => pattern.test(segment.quote))?.id ?? "";
  const evidenceOf = {
    conclusion: segments[0] && /项目|结论|目前|当前/.test(segments[0].quote)
      ? segments[0].id
      : pick(/项目|结论/),
    evidence: pick(/\d/),
    risk: pick(/风险|应对|备用|影响/),
    request: pick(/请|批准|确认|负责|交付/),
  };
  const wording = {
    conclusion: ["开头给出了项目当前结论。", "先用一句话说明项目现在处在什么状态。"],
    evidence: ["用稿件中的事实支撑了结论。", "补一组可核对的数据、时间或例子。"],
    risk: ["说明了风险与应对方式。", "补一句风险出现的条件和你的应对方式。"],
    request: ["给出了下一步或需要的支持。", "写清下一步动作、负责人和时间。"],
  };
  return {
    checks: Object.entries(evidenceOf).map(([criterion_id, quote_id]) => {
      const [met, missing] = wording[criterion_id];
      return quote_id
        ? { criterion_id, status: "met", quote_id, explanation: met, suggestion: "保持这一项的写法。" }
        : { criterion_id, status: "needs_revision", quote_id: "", explanation: missing, suggestion: missing };
    }),
  };
}

/**
 * 课内家教：help 类动作只给思路（verdict=help，answer_quote 必须为空）；
 * 反馈类动作要按答案是否把结论与证据对齐给 supported / needs_revision，
 * 并且 supported 必须引用稿件里的原句，否则服务端按「证据不匹配」拒收。
 */
function tutorFor(prompt) {
  const input = inputJsonFrom(prompt);
  const action = String(input.action ?? "explain");
  // 生成侧把稿件包成 submitted_answer 传给模型；兼容旧字段 submission。
  const submission = typeof input.submitted_answer === "string" ? input.submitted_answer
    : typeof input.submission === "string" ? input.submission : "";
  if (action !== "feedback") {
    return {
      message: "先看这一步：结论只写听者此刻最需要知道的事，再补一条能独立核对的依据。",
      next_step: "用自己的话写一句结论，并在后面补一条能核对的依据。",
      verdict: "help",
      answer_quote: "",
    };
  }
  // answer_quote 验收要覆盖「反馈引用了作答里不存在的句子」这条拒收路径（tutor 5.2）。
  // 用作答正文或反馈留言里的固定短语触发，返回一段确定不在作答正文里的引用，服务端必须按
  // 「证据不匹配」拒收（LEARNING_OUTPUT_INVALID），不得落成可用的 tutor turn。
  if (String(input.message ?? "").includes("模拟引用不存在的句子") || submission.includes("模拟引用不存在的句子")) {
    return {
      message: "这份答案把结论和证据对上了：先说清还缺什么，再用两条事实支撑。",
      next_step: "把这套写法迁移到本周一次真实汇报。",
      verdict: "supported",
      answer_quote: "这句引用并不存在于学生的作答正文中",
    };
  }
  const grounded = /尚未|还没|未全部|缺数据|缺少数/.test(submission);
  if (grounded) {
    const quote = (submission.match(/仍有[^。；]*缺数据/) ?? [""])[0] || submission.slice(0, 20);
    return {
      message: "这份答案把结论和证据对上了：先说清还缺什么，再用两条事实支撑。",
      next_step: "把这套写法迁移到本周一次真实汇报。",
      verdict: "supported",
      answer_quote: quote,
    };
  }
  return {
    message: "这份答案把结论说得比证据更满：稿件里还没有全部核实的依据。",
    next_step: "先补上仍未核实的那部分，再给结论。",
    verdict: "needs_revision",
    answer_quote: submission.slice(0, 20),
  };
}

/**
 * 一句话填表：只填能从愿望里稳定读到的字段。
 * 总课次只从明确表述中提取，留空时由大纲生成阶段建议。
 */
function briefIntakeFor(prompt) {
  const wish =
    (prompt.match(/"text"\s*:\s*"([^"]{1,200})"/) ?? [])[1] ??
    "用两周时间学会用 Python 处理 Excel 数据";
  const total = Number(wish.match(/(?:总共|总计|一共|共)\s*(\d+)\s*(?:课次|节课|课)/)?.[1]);
  return {
    title: wish.slice(0, 60),
    goal: wish.slice(0, 500),
    level: null,
    minutes: 25,
    pacing: "self_paced",
    weeks: null,
    sessions: null,
    lesson_count: total >= 2 && total <= 364 ? total : null,
  };
}

function bodyFor(kind, prompt = "") {
  if (kind === "brief_intake") return briefIntakeFor(prompt);
  if (kind === "reading_discovery") return discoveryFor(prompt);
  if (kind === "reading_guide") return READING_GUIDE_OUTPUT;
  if (kind === "reading_translation") return {
    translation: "这是一条用于验证英文段落翻译界面的联调示例。",
    notes: ["真实模型会按当前英文段落讲解词汇或句式。"],
  };
  if (kind === "learning_route") return courseDocumentFor(prompt);
  if (kind === "learning_practice_review") return practiceReviewFor(prompt);
  if (kind === "learning_tutor") return tutorFor(prompt);
  // 课时正文校验要求 8 个教学小节齐全、练习与参考分析之间有一条独立分隔线，
  // 且引用的链接必须全部来自已审阅来源；这里不带任何 URL，因此不需要 sources。
  if (kind === "learning_lesson") return lessonFor(prompt);
  if (kind === "lesson_solvability") return SOLVABILITY_OUTPUT;
  if (kind === "review") return REVIEW_OUTPUT;
  if (kind === "next_week_advice") {
    // 只输出合同允许的字段：decision/summary/tasks；evidence_ids 必须来自 INPUT_JSON 的 facts。
    // 无事实可引用时按合同只能 keep（证据必须非空且是已知事实 id）。
    const input = lessonInputFrom(prompt);
    const factIds = (Array.isArray(input.facts) ? input.facts : [])
      .map((fact) => fact && fact.id).filter((id) => typeof id === "string");
    const start = String(input.next_period_start ?? "");
    const end = String(input.next_period_end ?? "");
    const dayAfter = (date, n) => {
      const d = new Date(`${date}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    // 日期夹到 [max(start, 今天), end]：建议不应排在过去的日子。
    const today = new Date().toISOString().slice(0, 10);
    const firstDate = start && end ? (start > today ? start : (today <= end ? today : start)) : start;
    const second = firstDate && end && dayAfter(firstDate, 2) <= end ? dayAfter(firstDate, 2) : null;
    if (!start || !end || factIds.length === 0) {
      return { decision: "keep", summary: "mock 下周建议：本周没有可引用事实，建议维持原安排。", tasks: [] };
    }
    return {
      decision: "adjust",
      summary: "mock 下周建议：保留本周节奏，安排两个小步。",
      tasks: [
        {
          title: "完成一次 30 分钟的专注练习",
          scheduled_for: firstDate,
          estimated_minutes: 30,
          completion_criteria: "有可检查的产出",
          reason: "承接本周已开始的行动",
          evidence_ids: factIds.slice(0, 2),
        },
        ...(second ? [{
          title: "做一次 15 分钟的回顾整理",
          scheduled_for: second,
          estimated_minutes: 15,
          completion_criteria: "写一条可回看的记录",
          reason: "补一条复盘节奏",
          evidence_ids: [factIds[factIds.length - 1]],
        }] : []),
      ],
    };
  }
  if (kind === "plan") {
    // 计划场景带上 scheduled_for 与 steps：steps 只有在 AI 提案落计划时才会被创建
    // （lighttick-plan.service.ts 按 output.tasks[].steps 建 step 行），
    // 手动计划没有步骤，所以「最小步骤」验收必须走 AI 计划这条路。
    const periodStart = (prompt.match(/"period_start"\s*:\s*"(\d{4}-\d{2}-\d{2})"/) ?? [])[1];
    return {
      summary: "mock 计划：只保留一个可执行的关键任务",
      assumptions: ["mock 上游，仅用于链路验证"],
      tasks: [
        {
          title: "完成一次 30 分钟的专注练习",
          estimated_minutes: 30,
          priority: 100,
          completion_criteria: "有可检查的产出",
          ...(periodStart ? { scheduled_for: periodStart } : {}),
          steps: ["打开材料，先做 10 分钟", "记录一个可检查的产出", "用一句话写下次要接着做什么"],
          guidance: { purpose: "先开始，再判断要不要加量", expected_output: "一段可回看的记录" },
        },
      ],
    };
  }
  if (kind === "change_proposal") {
    // 接受提案要求至少一项合法 diff；空 diff 会在 accept 时被判 REQ_FIELD_INVALID。
    // 只调整上下文里第一项任务的预计时长，保持任务边界不越权。
    const input = lessonInputFrom(prompt);
    const tasks = Array.isArray(input.tasks) ? input.tasks : [];
    // 上下文可能同时含已完成的历史任务；accept 只接受仍可调整的任务。
    const open = tasks.filter(task => task && typeof task.id === "string" &&
      ["pending", "in_progress", "deferred"].includes(task.status));
    const first = open[0] ?? tasks.find(task => task && typeof task.id === "string");
    if (process.env.LIGHTTICK_LLM_MOCK_PROPOSAL_DEFER === "1" && first) {
      // G7 撤销走查用：产出 defer_task 排期调整类提案（撤销 v1 白名单动作）。
      const scheduled = typeof first.scheduled_for === "string" && !Number.isNaN(Date.parse(first.scheduled_for))
        ? new Date(first.scheduled_for) : new Date();
      scheduled.setDate(scheduled.getDate() + 7);
      return {
        diff: [{ action: "defer_task", task_id: first.id, scheduled_for: scheduled.toISOString() }],
        impact: { summary: "mock 上游把一项任务推迟一周" },
      };
    }
    return {
      diff: first ? [{
        action: "update_task",
        task_id: first.id,
        estimated_minutes: Math.max(1, Math.min(1440, Number(first.estimated_minutes) || 30)),
      }] : [],
      impact: { summary: "mock 上游只调整一项任务的预计时长" },
    };
  }
  return COACH_OUTPUT;
}

/**
 * 真实上游在 stream:true 时返回 SSE；课程 worker 现在走 completeViaStream，
 * 只回一个普通 JSON 会被判成 "Streaming response ended before [DONE]"。
 * 这里按 OpenAI chat.completion.chunk 的形状分片，最后补 finish_reason 与 [DONE]。
 */
function writeStream(response, body, model) {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const content = JSON.stringify(body);
  const id = `mock-${requestCount}`;
  const created = Math.floor(Date.now() / 1000);
  const size = 160;
  for (let i = 0; i < content.length; i += size) {
    const delta = content.slice(i, i + size);
    response.write(
      `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: { content: delta }, finish_reason: null }] })}\n\n`,
    );
  }
  response.write(
    `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1200, completion_tokens: 180, total_tokens: 1380 } })}\n\n`,
  );
  response.write("data: [DONE]\n\n");
  response.end();
}

/**
 * AI 找文章：只按序号引用 INPUT_JSON 里的搜索结果，摘要用中文重写 snippet。
 * 故意丢掉最后一条（模拟「列表页不值得读」被筛掉），验收能看出筛选真的发生了。
 */
function discoveryFor(prompt) {
  const input = inputJsonFrom(prompt);
  const rows = Array.isArray(input.results) ? input.results : [];
  const topic = typeof input.topic === "string" && input.topic ? input.topic : "科技";
  const picked = (publicReadingFixtures ? rows : rows.slice(0, -1)).slice(0, 5);
  return {
    candidates: picked.map(row => ({
      index: row.index,
      summary: publicReadingFixtures
        ? ([...String(row.snippet ?? "")].slice(0, 200).join("").trim() || "可打开原文查看文章详情。")
        : `这篇文章围绕「${String(row.title).slice(0, 30)}」展开：${String(row.snippet).slice(0, 80)}`,
      topic,
      reason: publicReadingFixtures ? "" : "与查询主题直接相关，且是可以完整阅读的文章页。",
    })),
  };
}

const server = createServer((request, response) => {
  const url = request.url ?? "/";

  if (request.method === "GET" && url.startsWith("/v1/models")) {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ object: "list", data: [{ id: "kimi/kimi-k2.5", object: "model" }] }));
    return;
  }

  // DeepSeek 兼容的 tools/search 上游：阅读发现（AI 找文章）本地联调用。
  if (request.method === "POST" && url.startsWith("/v1/tools/search")) {
    response.setHeader("X-LightTick-Search-Fixture", "1");
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      requestCount += 1;
      let payload = {};
      try { payload = JSON.parse(raw); } catch { payload = {}; }
      const query = String(payload.query ?? "");
      if (mode === "fail" || query.includes("模拟搜索失败")) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "mock search upstream failure" } }));
        console.log(`[mock] #${requestCount} search forced failure`);
        return;
      }
      const count = Math.max(1, Math.min(Number(payload.count) || 5, 10));
      if (publicReadingFixtures) {
        // 固定公开链接只用于验收，避免把样例冒充任意主题的实时搜索结果。
        const site = / site:([a-z\d.-]+)$/i.exec(query)?.[1];
        const text = query.replace(/ site:[a-z\d.-]+$/i, "");
        const topicMatches = /科技|技术|编程|swift|\bgo\b|并发/i.test(text) ? PUBLIC_READING_FIXTURES
          : /社会|心理|孤独|幸福|成长|social|happiness|loneliness/i.test(text) ? SOCIAL_READING_FIXTURES : [];
        const results = topicMatches.filter(row => {
          const host = new URL(row.url).hostname;
          return !site || host === site || host.endsWith(`.${site}`);
        }).slice(0, count);
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ results }));
        return;
      }
      // need_content=true 时返回正文节选：本地联调要看「收录后能读到节选、导读有料可写」。
      const withContent = payload.need_content === true;
      const results = Array.from({ length: count }, (_, index) => ({
        title: `${query.slice(0, 20)} · 深度文章 ${index + 1}`,
        url: `https://articles.example.com/${encodeURIComponent(query.slice(0, 20))}/${index + 1}`,
        snippet: `第 ${index + 1} 篇候选的搜索摘要：围绕「${query.slice(0, 20)}」的背景、证据与争议展开。`,
        ...(withContent ? { content: `这是第 ${index + 1} 篇的正文节选开头：文章先交代「${query.slice(0, 20)}」的背景，再列出证据与反例，最后给出作者自己的判断。节选到此为止，正文后半段没有返回。` } : {}),
        date: "2026-11-25",
      }));
      // 最后一条给列表页，验收「AI 筛掉不值得读的」时能看到它被丢掉。
      if (results.length > 1) {
        results[results.length - 1] = {
          title: `${query.slice(0, 20)} · 标签列表页`,
          url: `https://articles.example.com/tags/${encodeURIComponent(query.slice(0, 20))}`,
          snippet: "这是一个标签聚合列表页，不是单篇文章。",
          ...(withContent ? { content: "列表页内容：多篇文章的标题与链接汇总。" } : {}),
          date: null,
        };
      }
      console.log(`[mock] #${requestCount} search query=${query} results=${results.length}`);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ results }));
    });
    return;
  }

  if (request.method !== "POST" || !url.startsWith("/v1/chat/completions")) {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: `unsupported path ${url}` } }));
    return;
  }

  let raw = "";
  request.on("data", (chunk) => {
    raw += chunk;
  });
  request.on("end", () => {
    requestCount += 1;
    if (mode === "fail") {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "mock upstream forced failure" } }));
      console.log(`[mock] #${requestCount} forced failure`);
      return;
    }
    let payload = {};
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
    // 用解析后的 content 判定场景：直接 stringify messages 会把引号转义，匹配不到 schema 键名。
    const prompt = (payload.messages ?? [])
      .map((message) => (typeof message?.content === "string" ? message.content : ""))
      .join("\n");
    const kind = classify(prompt);
    // 故障注入：课内家教验收要覆盖「上游不可用」和「等不到结果」两种失败，
    // 用学员问题里的固定短语触发，避免前端为这两种情况造假数据。
    // 「模拟引用不存在的句子」是第三种注入（answer_quote 拒收路径），在 tutorFor 内处理。
    if (prompt.includes("模拟模型不可用")) {
      console.log(`[mock] #${requestCount} injected outage`);
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "mock upstream injected outage" } }));
      return;
    }
    if (prompt.includes("模拟超时")) {
      console.log(`[mock] #${requestCount} injected timeout (no response)`);
      return;
    }
    const body = bodyFor(kind, prompt);
    console.log(
      `[mock] #${requestCount} model=${payload.model ?? "unknown"} scene=${kind} chars=${raw.length} stream=${payload.stream === true}`,
    );
    // 课内家教验收要观察「生成中」这一真实状态（取消、撤回授权都在飞行中发生），
    // 本地 mock 立刻返回会让工作直接 succeeded、跳过 running；这里补一段固定延迟模拟真实上游。
    const reply = () => {
      if (payload.stream === true) {
        writeStream(response, body, payload.model ?? "mock-model");
        return;
      }
      const content = JSON.stringify(body);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: `mock-${requestCount}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: payload.model ?? "mock-model",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1200, completion_tokens: 180, total_tokens: 1380 },
        }),
      );
    };
    if (kind === "learning_tutor") {
      setTimeout(reply, 1200);
      return;
    }
    if (delayMs > 0) {
      setTimeout(reply, delayMs);
      return;
    }
    reply();
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[mock] openai-compatible upstream listening on http://127.0.0.1:${port}/v1 (mode=${mode})`);
});
