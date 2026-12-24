import { digest, fail } from "./native-learning.validation.ts";
import { conceptId } from "./concept-ledger.types.ts";
import { learningQuestions } from "./learning-questions.ts";

export const STRUCTURED_THINKING = "structured-thinking-v1";
export const STRUCTURED_THINKING_FOLLOWUP = "structured-thinking-followup-v1";
const followup = {
  title: "结构化思维 · 用追问核查依据",
  source: {
    kind: "text" as const,
    title: "LightTick 原创教学材料 · 用追问核查依据 v1",
    text: "汇报时先给可核对的结论，再把确定的事实和未核实的部分分开。听到追问时可以说明依据来自哪里，并给出下一次核实的时间点。原创合成示范：内部试用确认了 8 个功能可用，2 个功能还在复测。不能说所有功能已通过；可以交代已验证的范围，并说明复测结束后更新结果。",
  },
  concept: { id: "answer-with-evidence-and-boundaries-v1", title: "回答追问时说明依据与边界" },
  practice: {
    id: "reply-with-a-verified-boundary-v1",
    prompt: "你要向负责人汇报试运行结果：三个门店已确认可以上线，一个门店还在核对库存。对方追问「是不是四家都准备好了？」请写一句回答，说明核实范围以及下一步准备怎么做。",
    standard: "回答须说明三个门店已经确认，剩余一个仍在核对库存。下一步应等待或核对剩余库存再更新结论，不得把待核对写成确认或擅自承诺日期。",
    reference: "已核实的三个门店可以上线，第 4 家还在核对库存。我会在库存核对后补报这一家的结果。",
  },
};
const practice = {
  id: "conclusion-and-two-facts-v1",
  prompt: "团队收到 12 条客户反馈，9 条已核实，剩余 3 条仍待补数据。请先写一句给负责人看的结论，再用两条可核对的事实支撑它。",
  standard: "结论须保留仍待核实的范围或给出与其一致的下一步。两条依据应是不同、可核对的原始事实，不得把待核实的反馈写成已完成。",
  reference: "结论：可以先整理已核实的反馈，完整判断等缺少的数据补齐。依据一：12 条中已有 9 条核实。依据二：仍有 3 条缺数据。",
};
const source = {
  kind: "text" as const,
  title: "LightTick 原创教学材料 · 结构化思维 v1",
  text: "结论回答听者此刻最需要知道什么，依据是能独立核对的事实。把尚未核实的内容单列为待确认。原创合成示范：测试尚未完成；已通过 4 个用例，另有 2 个用例等待测试数据。结论要与证据数量及范围相符，不能把缺口当成已验证结果。",
};

export function tutorMaterial(topic: unknown) {
  if (topic === STRUCTURED_THINKING_FOLLOWUP) {
    return { topic, title: followup.title, source: followup.source, source_digest: digest(followup.source.text),
      concept: followup.concept, question: {
        id: followup.practice.id, prompt: followup.practice.prompt, standard: followup.practice.standard,
      } };
  }
  if (topic !== STRUCTURED_THINKING) fail(422, "目前没有这项家教材料。可以选择结构化思维或使用课程编辑。");
  return {
    topic: STRUCTURED_THINKING,
    title: "结构化思维 · 结论与依据",
    source,
    source_digest: digest(source.text),
    concept: { id: "conclusion-and-evidence-v1", title: "先说结论，再给可核对的依据" },
    question: { id: practice.id, prompt: practice.prompt, standard: practice.standard },
  };
}

function splitTutorContent(content: string) {
  const headings: { depth: number; title: string; start: number; end: number }[] = [];
  let fence: string | undefined;
  let offset = 0;
  for (const line of content.split("\n")) {
    const text = line.replace(/\r$/, "");
    const end = offset + line.length + 1;
    const fenceMarker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(text);
    if (fenceMarker) {
      const [, marker, tail] = fenceMarker;
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && !tail.trim()) fence = undefined;
    } else if (!fence) {
      const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(text);
      if (heading) headings.push({ depth: heading[1].length, title: heading[2], start: offset, end });
    }
    offset = end;
  }
  const sections = headings.filter(heading =>
    /^(?:[一二三四五六七八九十\d]+[、.．)）][ \t]*)?参考分析(?:$|[ \t：:（(])/.test(heading.title),
  );
  if (sections.length !== 1) fail(422, "家教正文必须包含一段可单独呈现的参考分析。");
  const analysis = sections[0], start = analysis.start;
  const end = headings.find(heading => heading.start > start && heading.depth <= analysis.depth)?.start ?? content.length;
  if (!content.slice(analysis.end, end).trim()) fail(422, "家教参考分析缺少正文。");
  return {
    body: (content.slice(0, start) + content.slice(end)).trim(),
    reference_analysis: content.slice(start, end).trim(),
  };
}

export function tutorPublication(topic: string, content: string) {
  const material = tutorMaterial(topic);
  const split = splitTutorContent(content);
  return {
    topic: material.topic,
    source_title: material.source.title,
    source_digest: material.source_digest,
    concept: material.concept,
    question: material.question,
    body: split.body,
    reference_analysis: (topic === STRUCTURED_THINKING_FOLLOWUP ? followup.practice.reference : practice.reference) +
      "\n\n" + split.reference_analysis,
  };
}

/** 普通课节的发布态家教载荷：正文与参考分析都来自本课已发布内容，来源注记来自发布态 design。 */
export function publishedTutorPublication(
  publication: { content: string; references: string; sourceUrl?: string },
  design: Record<string, unknown> | undefined,
  routeId: string,
) {
  const material = publishedTutorMaterial(publication, design, routeId);
  const split = splitTutorContent(publication.content);
  return {
    topic: material.topic,
    source_title: material.source.title,
    source_digest: material.source_digest,
    concept: material.concept,
    question: material.question,
    body: split.body,
    reference_analysis: split.reference_analysis,
  };
}

/** 正文里按 ## 标题取一段可见内容（到下一个同级/更高级标题为止）。 */
function markdownSection(content: string, title: string) {
  const lines = content.split("\n");
  let start = -1, level = 0;
  for (let i = 0; i < lines.length; i++) {
    const match = /^(#{2,6})\s+(.+?)\s*$/.exec(lines[i]!.replace(/\r$/, ""));
    if (!match) continue;
    if (start < 0) {
      if (match[2] === title) { start = i + 1; level = match[1]!.length; }
      continue;
    }
    if (match[1]!.length <= level) return lines.slice(start, i).join("\n").trim();
  }
  return start < 0 ? "" : lines.slice(start).join("\n").trim();
}

const clip = (value: string, max: number) => Array.from(value).slice(0, max).join("");

/**
 * 通用课节家教的第二路径：从发布态 design 与已核对来源构造家教材料。
 * 内置主题（tutorTopic 非空）仍走 tutorMaterial；无 design 的历史课节没有家教。
 */
export function publishedTutorMaterial(
  publication: { content: string; references: string; sourceUrl?: string },
  design: Record<string, unknown> | undefined,
  routeId: string,
) {
  if (!design) fail(404, "This lesson version has no tutor material.");
  const primaryConcept = typeof design.primary_concept === "string" ? design.primary_concept.trim() : "";
  const objective = typeof design.objective === "string" ? design.objective.trim() : "";
  const rubric = Array.isArray(design.exercise_rubric)
    ? design.exercise_rubric.map((entry: any) => typeof entry?.standard === "string" ? entry.standard.trim() : "").filter(Boolean)
    : [];
  if (!primaryConcept || !objective || !rubric.length) fail(404, "This lesson version has no tutor material.");
  const references = publication.references.trim();
  const sourceUrl = (publication.sourceUrl ?? "").trim();
  const sourceText = clip([references, sourceUrl].filter(Boolean).join("\n"), 6000) || clip(publication.content, 6000);
  const sourceTitleLine = references.split("\n").find(line => line.trim());
  const question = learningQuestions(publication.content)[0]!;
  const excerpt = clip(
    [markdownSection(publication.content, "概念"), markdownSection(publication.content, "示范")]
      .filter(Boolean).join("\n\n"),
    1800,
  );
  return {
    topic: "lesson:" + conceptId(routeId, primaryConcept),
    title: primaryConcept,
    source: {
      kind: "text" as const,
      title: clip((sourceTitleLine ?? "本课已核对来源").replace(/^[#>*\-\s]+/, ""), 200),
      text: sourceText,
    },
    source_digest: digest(sourceText),
    concept: { id: conceptId(routeId, primaryConcept), title: primaryConcept },
    question: { id: question.id, prompt: question.prompt, standard: clip([...rubric, objective].join("；"), 2000) },
    excerpt,
  };
}
