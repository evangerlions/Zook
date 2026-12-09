import { ApplicationError } from "../../../shared/errors.ts";

/**
 * 课节代码门（verify-and-bind-lesson-feedback 4.6–4.9、5.1）。
 *
 * 这些检查不调模型、不增加成本，只在生成结果上跑确定性规则：
 * - B3 算式：只重算含显式等号且两侧均为纯数值表达式的句子；日期、区间、百分比、版本号一律跳过（标 unverified）。
 * - B4 单选：选项去重、正确项恰好一个、答案键必须落在选项集合内。
 * - B5 否定题干：练习题干出现"不正确/除外/NOT/EXCEPT"等否定式时拒绝。
 * - B6 答案泄漏：只比对参考分析中的判定句，要求连续 ≥12 字与可见区完全一致；概念段复述不算。
 * - C2 时长对账：正文里显式声明的"本课/合计 N 分钟"必须等于蓝图；分段分钟之和（声明两段以上时）同样必须相等。
 *
 * 误报比漏报更贵：规则一律「宁可不查，不可误杀」，无法判定的形态跳过并在结果里标 unverified。
 */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
const SEPARATOR = /^ {0,3}---[ \t]*$/m;

export interface LessonCodeGateResult {
  /** 直接失败，不给修复机会（B3 不等、C2 对账不符）。 */
  fatal: string[];
  /** 可定向修复一次的问题（B4/B5/B6）。 */
  repairable: string[];
  /** 跳过而无法判定的检查项，留档用。 */
  unverified: string[];
}

export function lessonRegions(content: string): { visible: string; reference: string } {
  const match = SEPARATOR.exec(content);
  if (!match) return { visible: content, reference: "" };
  const at = match.index;
  return {
    visible: content.slice(0, at),
    reference: content.slice(at + match[0].length),
  };
}

/** 数值表达式：只允许数字、四则运算符、括号、小数点与空白。 */
const NUMERIC = /^[\d\s()+\-*/×÷.]+$/;

function numericValue(expr: string): number | null {
  const source = expr.replace(/×/g, "*").replace(/÷/g, "/").trim();
  if (!NUMERIC.test(source)) return null;
  if (!/\d/.test(source)) return null;
  // 只允许一层括号内的四则运算，避免把复杂排版当表达式。
  if ((source.match(/\(/g) ?? []).length !== (source.match(/\)/g) ?? []).length) return null;
  try {
    const tokens = source.match(/\d+(?:\.\d+)?|[+\-*/()]/g);
    if (!tokens) return null;
    const rebuilt = tokens.join("");
    if (rebuilt.replace(/[+\-*/()]/g, "").length !== source.replace(/[+\-*/()\s]/g, "").length) return null;
    return evaluate(tokens);
  } catch {
    return null;
  }
}

function evaluate(tokens: string[]): number {
  let index = 0;
  const peek = () => tokens[index];
  const take = () => tokens[index++];
  const factor = (): number => {
    const token = take();
    if (token === undefined) throw new Error("unexpected end");
    if (token === "-") return -factor();
    if (token === "+") return factor();
    if (token === "(") {
      const value = expression();
      if (take() !== ")") throw new Error("unbalanced");
      return value;
    }
    if (/^\d/.test(token)) return Number(token);
    throw new Error("unexpected token");
  };
  const term = (): number => {
    let value = factor();
    for (;;) {
      const token = peek();
      if (token === "*" || token === "/") {
        take();
        const right = factor();
        if (token === "/") {
          if (right === 0) throw new Error("divide by zero");
          value /= right;
        } else value *= right;
      } else return value;
    }
  };
  const expression = (): number => {
    let value = term();
    for (;;) {
      const token = peek();
      if (token === "+" || token === "-") {
        take();
        const right = term();
        value = token === "+" ? value + right : value - right;
      } else return value;
    }
  };
  const value = expression();
  if (index !== tokens.length) throw new Error("trailing tokens");
  if (!Number.isFinite(value)) throw new Error("not finite");
  return value;
}

/** 带百分号的数值按 /100 折算；「= 80%」与「= 0.8」因此等价。 */
function percentValue(raw: string): number | null {
  const hasPercent = /[%％]/.test(raw);
  const value = numericValue(raw.replace(/[%％]/g, " "));
  if (value === null) return null;
  return hasPercent ? value / 100 : value;
}

/** B3：逐句重算显式等式；只有两侧都能解析成纯数值才判断，否则跳过。 */
function arithmeticIssues(content: string, unverified: string[]): string[] {
  const issues: string[] = [];
  // 只抓「纯数值表达式 = 纯数值表达式」这一小段，前后中文说明不参与解析，避免整句判定把算式漏掉。
  // 百分号必须参与解析：真实语料「4/5 = 80%」曾因 % 不在字符类里被读成 0.8 vs 80 而误判致命。
  const equalities = content.matchAll(/([\d()+.\s+\-*/×÷%％]+)\s*(?:=|＝)\s*([\d()+.\s+\-*/×÷%％]+)/g);
  let evaluated = 0;
  for (const match of equalities) {
    const left = percentValue(match[1]!);
    const right = percentValue(match[2]!);
    if (left === null || right === null) continue;
    evaluated += 1;
    if (Math.abs(left - right) > 1e-9) {
      issues.push(`Lesson arithmetic "${match[0].trim()}" does not add up (${left} vs ${right}); correct the numbers or drop the equation.`);
    }
  }
  if (evaluated === 0) unverified.push("arithmetic:no_numeric_equality");
  return issues;
}

const OPTION_LINE = /^\s*(?:[-*]\s+)?[(（]?([A-Ha-h])[)）.．、]\s*(.+)$/;
const ANSWER_KEY = /答案[：:][ \t]*([A-Ha-h](?:[ \t、,，/]+[A-Ha-h])*)/g;
const CHOICE_STEM = /单选|以下哪[项个]|下列哪[项个]|哪一项|选择一[项个]|请选择|multiple choice|which (?:of|one)|choose (?:one|the)/i;
const NON_SINGLE = /多选|不定项|分类|归类|配对|multiple answers|select all/i;

/** B4: a lettered list is only a choice group when the exercise identifies it as such. */
function choiceIssues(exercise: string, reference: string, repairable: string[], unverified: string[]): void {
  const groups: { stem: string; options: { label: string; body: string }[] }[] = [];
  let stem = "";
  let group: (typeof groups)[number] | undefined;
  for (const line of exercise.split(/\r?\n/)) {
    const match = OPTION_LINE.exec(line);
    if (match) {
      if (!group) {
        group = { stem, options: [] };
        groups.push(group);
      }
      group.options.push({ label: match[1]!.toUpperCase(), body: match[2]!.replace(/[\s，。、（）()]/g, "") });
    } else if (line.trim()) {
      if (group) stem = "";
      group = undefined;
      stem = (stem + "\n" + line).slice(-800);
    }
  }
  const answers = [...reference.matchAll(ANSWER_KEY)];
  const choices = groups.filter(({ stem, options }) => options.length >= 2 && !NON_SINGLE.test(stem) &&
    (CHOICE_STEM.test(stem) || (groups.length === 1 && answers.length === 1)));
  if (!choices.length) {
    unverified.push("choice:no_confirmed_single_choice");
    return;
  }
  for (const { options } of choices) {
    const labels = new Set<string>();
    const bodies = new Map<string, string>();
    for (const option of options) {
      const previous = bodies.get(option.body);
      if (previous) repairable.push(`Lesson choice options ${previous} and ${option.label} are duplicates; regenerate distinct options.`);
      else if (labels.has(option.label)) repairable.push(`Lesson choice repeats option label ${option.label} within one question.`);
      bodies.set(option.body, option.label);
      labels.add(option.label);
    }
    // Across multiple questions, an unnumbered answer cannot safely be assigned to a group.
    if (choices.length !== 1 || answers.length !== 1) {
      unverified.push("choice:answer_key_unassigned");
      continue;
    }
    const correct = answers[0]![1]!.toUpperCase().match(/[A-H]/g) ?? [];
    if (correct.length !== 1) repairable.push("Lesson choice answer key lists more than one correct option; keep exactly one.");
    else if (!labels.has(correct[0]!)) repairable.push(`Lesson choice answer key points at ${correct[0]}, which is not among the listed options.`);
  }
}

const NEGATIVE_STEM = /(不正确|不属于|不包括|除外|错误的是|以下哪项不是|not\s+correct|which\s+is\s+not|EXCEPT|NOT\s+TRUE)/i;

function sectionBody(content: string, name: string): string {
  const start = content.search(new RegExp(`^ {0,3}#{1,6}[ \\t]+(?:[一二三四五六七八九十\\d]+[、.．)）][ \\t]*)?${name}`, "m"));
  if (start < 0) return "";
  const rest = content.slice(start + 1);
  const next = rest.search(/^ {0,3}#{1,6}[ \t]+/m);
  return next > 0 ? rest.slice(0, next) : rest;
}

/** B5：练习题干不得用否定式。只查练习段，避免概念段的「边界」等说明被误伤。 */
function negativeStemIssues(visible: string, repairable: string[], unverified: string[]): void {
  const exercise = sectionBody(visible, "练习");
  if (!exercise.trim()) {
    unverified.push("negative_stem:no_exercise_section");
    return;
  }
  const match = NEGATIVE_STEM.exec(exercise);
  if (match) {
    repairable.push(`Lesson exercise stem uses a negative form ("${match[1]}"); rewrite the stem positively.`);
  }
}

function normalizeForLeak(text: string): string {
  return text.replace(/[\s，。、；：！？""''（）()《》【】…—·.,;:!?]/g, "");
}

/**
 * B6：参考分析的判定句若在可见区连续出现 ≥20 字，判为答案泄漏。
 * 窗口经过两轮实测校准：12 → 16 → 20。中文里 12–16 字的重合是常态（原则句、判定标准、
 * 术语串都会命中），B 课第 6 节因「首句必须是明确的结论判断」（13 字）和
 * 「只有已核对的事项可以作为确定依据」（16 字）两例整节课被误杀；
 * 真正要拦的是把整句答案搬进正文，那类句子通常在 20 字以上。
 * 调宽窗口是拿「漏检极短答案」换「不误杀整节课」，方向与 4.6「宁可不查，不可误杀」一致。
 */
function leakageIssues(visible: string, reference: string, repairable: string[], unverified: string[]): void {
  if (!reference.trim()) {
    unverified.push("leakage:no_reference_section");
    return;
  }
  const visibleNormalized = normalizeForLeak(visible);
  const sentences = reference.split(/[。！？；\n]/).map(line => line.trim()).filter(Boolean);
  const WINDOW = 20;
  let comparable = 0;
  for (const sentence of sentences) {
    const normalized = normalizeForLeak(sentence);
    const cjk = (normalized.match(CJK) ?? []).length;
    if (cjk < WINDOW) continue;
    comparable += 1;
    for (let index = 0; index + WINDOW <= normalized.length; index += 1) {
      const window = normalized.slice(index, index + WINDOW);
      if ((window.match(CJK) ?? []).length < WINDOW) continue;
      if (visibleNormalized.includes(window)) {
        repairable.push(`Lesson reference analysis repeats a decisive sentence in the visible body ("${window}…"); rewrite the analysis so the answer stays below the separator.`);
        return;
      }
    }
  }
  if (comparable === 0) unverified.push("leakage:no_sentence_long_enough");
}

/** C3：答案分叉词。取自真实课节（BG08 2026-12-06）：参考分析里写「可能有争议…或者如果…则…」，
 *  练习就没有唯一判定，评分只能靠主观。这里只收「明确承认不唯一」的说法，
 * 不碰「取决于是否指明责任人」这类教学判据句，避免误杀。 */
const ANSWER_KEY_AMBIGUITY = ["可能有争议", "不唯一", "两种答案", "无法确定", "也可以算", "存在歧义"];

/** 参考分析是判分依据：要么给出一个可执行的唯一结论，要么至少显式声明判定口径。 */
function answerKeyIssues(reference: string, repairable: string[], unverified: string[]): void {
  if (!reference.trim()) return;
  if (!/(答案|结论|标准答案|判定口径)/.test(reference)) unverified.push("answer_key:no_explicit_answer");
  const ambiguous = ANSWER_KEY_AMBIGUITY.find(word => reference.includes(word));
  if (ambiguous)
    repairable.push(`Lesson reference analysis leaves the exercise answer open ("${ambiguous}"); state one decisive answer or one explicit grading criterion instead of two possible answers.`);
}

/** B2：盲解者在 solved_answer 里点名的选项字母；多个不同字母视为拿不准，返回 null。 */
function solvedChoiceLetter(text: string): string | null {
  const explicit = [...text.matchAll(/(?:选项|选择|选|应选|答案\s*[是为]|答案[:：])\s*[（(]?([A-Ha-h])[)）]?(?![a-zA-Z0-9])/g)]
    .map(match => match[1]!.toUpperCase());
  const unique = [...new Set(explicit)];
  if (unique.length > 1) return null;
  if (unique.length === 1) return unique[0]!;
  const standalone = text.trim().match(/^[（("'“']?([A-Ha-h])[)）。.、"'”，,]?(?:\s|$)/);
  return standalone ? standalone[1]!.toUpperCase() : null;
}

/** B2：文本里的「唯一最终答案数值」。只认答案句里恰好出现一个数字的句子；
 * 一句出现多个数字（如「4/5 = 80%」）就认不出哪个是最终答案，跳过不比对。 */
function uniqueNumericAnswer(text: string): { value: number; raw: string } | null {
  const candidates = new Map<number, string>();
  let contradictory = false;
  for (const sentence of text.split(/[。！？；\n]/)) {
    if (!/(最终答案|正确答案|答案|计算结果|结论|结果)/.test(sentence)) continue;
    const tokens = [...sentence.matchAll(/[+\-]?\d+(?:\.\d+)?\s*[%％]?/g)].map(match => match[0].trim());
    if (tokens.length !== 1) continue;
    const value = percentValue(tokens[0]!);
    if (value === null) continue;
    if (candidates.size && ![...candidates.keys()].some(v => Math.abs(v - value) <= 1e-6)) contradictory = true;
    candidates.set(value, tokens[0]!);
  }
  if (!candidates.size || contradictory) return null;
  const [value, raw] = [...candidates.entries()][0]!;
  return { value, raw };
}

/**
 * B2 答案一致性（improve-ai-course-design-quality 4.3 启用）：
 * 盲解者给出的独立答案与参考分析的唯一结论比对，只对闭合题（单选、唯一数值答案）生效。
 *
 * 两侧都必须能抽出唯一答案才比对；抽不出来就跳过并留档——宁可不查，不可误杀。
 * 盲解者也可能答错，所以不一致只判「答案键存疑」：runner 定向重写参考分析一次，
 * 仍不一致就带着 answer_key: suspect 留档发布，不无限卡住一份能教的课。
 */
export function answerConsistencyIssues(
  solvedAnswer: string,
  content: string,
): { comparable: boolean; suspect: string[]; unverified: string[] } {
  const { reference } = lessonRegions(content);
  const suspect: string[] = [];
  const unverified: string[] = [];
  const solved = solvedAnswer.trim();
  if (!solved) {
    unverified.push("answer_consistency:no_solved_answer");
    return { comparable: false, suspect, unverified };
  }
  // 单选：参考分析给出唯一「答案：X」且盲解也点名单一选项字母时才比对；
  // 比完就返回，避免把选项字母后带的数字当数值答案。
  const keys = [...reference.matchAll(ANSWER_KEY)].flatMap(match => match[1]!.toUpperCase().match(/[A-H]/g) ?? []);
  const uniqueKeys = [...new Set(keys)];
  const solvedLetter = solvedChoiceLetter(solved);
  if (uniqueKeys.length === 1) {
    if (!solvedLetter) {
      unverified.push("answer_consistency:choice_not_comparable");
      return { comparable: false, suspect, unverified };
    }
    if (solvedLetter !== uniqueKeys[0])
      suspect.push(`Lesson answer key may be wrong: the blind solve chose option ${solvedLetter} but the reference analysis keys ${uniqueKeys[0]}; re-derive the reference analysis and state one decisive answer with verifiable steps.`);
    return { comparable: true, suspect, unverified };
  }
  const expected = uniqueNumericAnswer(reference);
  const got = uniqueNumericAnswer(solved);
  if (!expected || !got) {
    unverified.push(!expected ? "answer_consistency:no_numeric_answer_key" : "answer_consistency:no_numeric_solved_answer");
    return { comparable: false, suspect, unverified };
  }
  if (Math.abs(expected.value - got.value) > 1e-6)
    suspect.push(`Lesson answer key may be wrong: the blind solve computed ${got.raw} but the reference analysis gives ${expected.raw}; re-derive the reference analysis and state one decisive answer with verifiable steps.`);
  return { comparable: true, suspect, unverified };
}

const DECLARED_TOTAL = /(?:本课|本节|合计|总计|共计|共)[^。\n]{0,8}?(\d+(?:\.\d+)?)\s*分钟/g;
const SECTION_MINUTES = /^ {0,3}#{1,6}[ \t]+[^\n]*?(回忆检查|引导问题|概念|示范|边界|练习|参考分析|自查|记忆提示|迁移任务)[^\n]*?(\d+(?:\.\d+)?)\s*分钟/gm;

/** C2：显式声明的总时长与分段分钟之和必须等于蓝图分钟。 */
function durationIssues(content: string, blueprintMinutes: number, unverified: string[]): string[] {
  const issues: string[] = [];
  let checked = 0;
  for (const match of content.matchAll(DECLARED_TOTAL)) {
    const minutes = Number(match[1]);
    checked += 1;
    if (Math.abs(minutes - blueprintMinutes) > 0.01) {
      issues.push(`Lesson declares ${minutes} minutes but the blueprint budget is ${blueprintMinutes} minutes; align the stated length.`);
    }
  }
  const sections = [...content.matchAll(SECTION_MINUTES)].map(match => ({
    name: match[1]!,
    minutes: Number(match[2]),
  }));
  if (sections.length >= 2) {
    const sum = sections.reduce((total, section) => total + section.minutes, 0);
    checked += 1;
    if (Math.abs(sum - blueprintMinutes) > 1) {
      issues.push(`Lesson section minutes add up to ${sum} but the blueprint budget is ${blueprintMinutes} minutes; reconcile the per-section timing.`);
    }
  }
  if (checked === 0) unverified.push("duration:no_declared_minutes");
  return issues;
}

/**
 * C4 示例人物来源（BG08 真实样本驱动）：示例/迁移场景里的人物指称必须来自给定材料，
 * 或在首次出现处显式标注「教学虚构」。BG08 两个真实课节凭空编造「王经理/李工/张总/小赵」被判编造事实，
 * 当时只有评审模型能发现——这里补确定性检查。只认「姓+职称」「小X/老X」这类高置信人物指称；
 * 给定材料里有、或就近标注了教学虚构的都放行。宁可不查，不可误杀。
 */
const PERSON_SURNAME = "王李张刘陈杨黄赵周吴徐孙马朱胡林郭何高罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱侯江尹薛段雷龙史陶黎贺顾毛郝龚邵万钱严武戴莫孔向汤";
const PERSON_REF = new RegExp(`(?:老|小)[${PERSON_SURNAME}](?![${PERSON_SURNAME}])|[${PERSON_SURNAME}](?:经理|总监|总裁|总工|工程师|老师|主任|医生|同学|师傅|会计|秘书|工|总)`, "g");
const FICTION_LABEL = /教学虚构|虚构示例|虚构人物|假设人物|hypothetical/i;

function inventedFactsIssues(visible: string, givenFacts: string | null, repairable: string[], unverified: string[]): void {
  if (givenFacts == null) {
    unverified.push("invented_facts:no_sources_to_check");
    return;
  }
  const seen = new Set<string>();
  for (const match of visible.matchAll(PERSON_REF)) {
    const token = match[0];
    const at = match.index ?? 0;
    // 「三分钟工作汇报」跨词边界命中「钟工」，不算人物的首次出现。
    if (token === "钟工" && visible.startsWith("分钟工作", at - 1)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    if (givenFacts.includes(token)) continue;
    // 「就近标注」按段落/行边界取窗：首现所在段（或紧邻上一行）内任何位置的
    // 教学虚构标注都算数。定宽 60 字符窗口会把段首标注误判为未标注（真实模型
    // 修复回合实测：按提示重标仍被拦），宁可不查，不可误杀。
    const lookbackStart = Math.max(0, at - 240);
    const lookback = visible.slice(lookbackStart, at);
    const boundary = Math.max(lookback.lastIndexOf("\n\n"), lookback.lastIndexOf("\n"));
    const window = visible.slice(lookbackStart + (boundary >= 0 ? boundary + 1 : 0), at + 120);
    if (FICTION_LABEL.test(window)) continue;
    repairable.push(`Lesson example names a person (${token}) that appears in none of the given source material; use names from the sources or label the example as teaching fiction (教学虚构) at first mention.`);
  }
}

export function lessonCodeGates(content: string, blueprintMinutes: number, givenFacts?: string | null): LessonCodeGateResult {
  const { visible, reference } = lessonRegions(content);
  const fatal: string[] = [];
  const repairable: string[] = [];
  const unverified: string[] = [];
  fatal.push(...arithmeticIssues(content, unverified));
  choiceIssues(sectionBody(visible, "练习"), reference, repairable, unverified);
  negativeStemIssues(visible, repairable, unverified);
  // 找错/改错类练习天然要把待改原句放进正文（示范与练习都要引用），
  // 而参考分析必然引用同一句给判定，逐字比对必然误判泄漏（D 课第 4 节实测）。
  // 这类题不查泄漏，改为 unverified 留档，避免用「引用同一句」否定一份找错题。
  const practiceStart = visible.search(/\n\s*#+\s*练习/);
  const practiceText = practiceStart >= 0 ? visible.slice(practiceStart) : "";
  if (/(找出|检查|修改|订正|对照|纠错|改正|不符)/.test(practiceText)) {
    unverified.push("leakage:skipped_for_correction_task");
  } else {
    leakageIssues(visible, reference, repairable, unverified);
  }
  answerKeyIssues(reference, repairable, unverified);
  inventedFactsIssues(visible, givenFacts ?? null, repairable, unverified);
  fatal.push(...durationIssues(content, blueprintMinutes, unverified));
  return { fatal, repairable, unverified };
}

/** 直接失败用 fatal；可修复问题带 repair_targets，由 runner 决定是否再生成一次。 */
export function assertLessonCodeGates(content: string, blueprintMinutes: number, givenFacts?: string | null): void {
  const result = lessonCodeGates(content, blueprintMinutes, givenFacts);
  if (result.fatal.length) throw new ApplicationError(422, "VALIDATION_ERROR", result.fatal[0]!);
  if (result.repairable.length) {
    throw new ApplicationError(422, "VALIDATION_ERROR", result.repairable[0]!, {
      lesson_code_gate: true,
      repair_targets: result.repairable,
    });
  }
}
