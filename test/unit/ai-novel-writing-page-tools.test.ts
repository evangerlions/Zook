import assert from "node:assert/strict";
import test from "node:test";

import { buildAiNovelStreamRequestPlan } from "../../src/modules/ai-novel/ai-novel-chat-request-plan.ts";
import { resolveAiNovelChatScene } from "../../src/modules/ai-novel/ai-novel-llm-scenes.ts";
import { buildAiNovelPromptAssembly } from "../../src/modules/ai-novel/ai-novel-llm-prompts.ts";
import { writingPageTools } from "../../src/modules/ai-novel/tools/writing-page-tools.ts";

const names = [...writingPageTools.map(tool => tool.name), "edit_draft", "rename_chapter", "read_draft_line", "read_book_context"];
const messages = [{ role: "user" as const, content: "Generate the next chapter." }];
const context = { suppliedTools: ["read_draft", ...names] };

test("Writing prompt V2 uses tool guidance in registry order on 1.9.0 and later", () => {
  const suppliedTools = ["read_draft", "read_writing_context", "advance_chapter", "navigate_to_passage"];
  const planFor = (appVersion: string, tools = suppliedTools) => buildAiNovelStreamRequestPlan({
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1",
    appVersion,
    context: { suppliedTools: tools },
    messages,
  });

  const first = planFor("1.9.0");
  const later = planFor("2.0.0", [...suppliedTools].reverse());
  assert.deepEqual(first.messages[0], later.messages[0]);
  const prompt = first.messages[0]!.content!;
  assert.match(prompt, /After generation succeeds, normally read the saved draft/);
  assert.match(prompt, /When the author asks to locate or jump to a passage/);
  assert.equal(prompt.match(/For page actions,/g)?.length, 1);
  assert.doesNotMatch(JSON.stringify(first.providerOptions?.tools), /writingPrompt|requiresTools/);

  const missingContext = planFor("1.9.0", ["read_draft", "advance_chapter"]);
  assert.match(missingContext.messages[0]!.content!, /call advance_chapter once per chapter/);
  assert.doesNotMatch(missingContext.messages[0]!.content!, /After generation succeeds|navigate_to_passage/);
  assert.match(planFor("1.8.0").messages[0]!.content!, /pass chapterIndex, offset and limit to read_draft/);
});

test("page tools require Writing Pi, a supported release and the app handler", () => {
  const request = { profile: "write_turn" as const, messages, context, agentProtocol: "pi-v1" as const };
  for (const appVersion of [undefined, "bad", "1.8.0", "1.8.0+1080000", "1.8.9"]) {
    const assembly = buildAiNovelPromptAssembly({ ...request, appVersion });
    assert.deepEqual(assembly.tools.map(tool => tool.name), ["read_draft"]);
    assert.doesNotMatch(assembly.messages[0]!.content!, /awaiting_confirmation/);
  }
  const supported = buildAiNovelPromptAssembly({ ...request, appVersion: "1.9.0+1090000" });
  assert.deepEqual(new Set(supported.tools.map(tool => tool.name)), new Set(context.suppliedTools));
  assert.doesNotMatch(supported.messages[0]!.content!, /queued|awaiting_confirmation/);
  assert.match(supported.messages[0]!.content!, /Use advance_chapter only when the author explicitly asks/);
  assert.match(supported.messages[0]!.content!, /call advance_chapter once per chapter/);
  assert.match(supported.messages[0]!.content!, /when generation is cancelled or fails/);
  assert.match(supported.messages[0]!.content!, /Use read_book_context/);
  assert.match(supported.messages[0]!.content!, /use the returned targetChapter and its nearbyChapters/);
  assert.match(supported.messages[0]!.content!, /If the task needs more text and nextRead is present/);
  assert.deepEqual(supported.tools.find(tool => tool.name === "read_book_context")?.inputSchema, {
    type: "object", additionalProperties: false, properties: {
      chapterIndex: { type: "integer", minimum: 1, description: "One-based chapter number. Supply chapterIndex or title, or omit both for the current chapter." },
      title: { type: "string", minLength: 1, description: "Exact chapter title. If several match, the result lists the candidates." },
    },
  });
  assert.match(supported.messages[0]!.content!, /DRAFT_LINE_TOO_LONG.*nextLineRead.*read_draft_line/);
  const readLine = supported.tools.find(tool => tool.name === "read_draft_line")!;
  assert.deepEqual(readLine.inputSchema.required, ["chapterId", "revisionId", "line"]);
  assert.deepEqual(Object.keys(readLine.inputSchema.properties as Record<string, unknown>),
    ["chapterId", "revisionId", "line", "columnOffset"]);

  for (const profile of ["chapter_draft", "history_chapter_qa"] as const) {
    const assembly = buildAiNovelPromptAssembly({ ...request, profile, appVersion: "1.9.0" });
    assert.deepEqual(
      assembly.tools.filter(tool => names.includes(tool.name)).map(tool => tool.name),
      profile === "chapter_draft" ? ["read_draft_line", "edit_draft"] : [],
    );
  }
  assert.equal(buildAiNovelPromptAssembly({
    ...request, agentProtocol: undefined, appVersion: "1.9.0",
  }).tools.some(tool => names.includes(tool.name)), false);
  assert.equal(buildAiNovelPromptAssembly({
    ...request, context: { suppliedTools: ["set_first_line_indent"] }, appVersion: "1.9.0",
  }).messages[0]!.content!.includes("awaiting_confirmation"), false);
});

test("Writing sends passage navigation to the model only when the client supplies it", () => {
  const planFor = (suppliedTools: string[]) => buildAiNovelStreamRequestPlan({
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1",
    appVersion: "1.9.0",
    context: { suppliedTools },
    messages: [{ role: "user", content: "Show me where this happens in Chapter 2." }],
  });
  const supported = planFor(["read_draft", "navigate_to_passage"]);
  const navigate = supported.providerOptions?.tools?.find(tool => tool.function.name === "navigate_to_passage");
  assert.deepEqual(navigate?.function.parameters, {
    type: "object",
    additionalProperties: false,
    required: ["chapterId", "quote"],
    properties: {
      chapterId: {
        type: "integer", minimum: 0, description: "Stable chapter ID from read_book_context or search_story_history.",
      },
      quote: {
        type: "string", minLength: 1, maxLength: 2048,
        description: "A short exact excerpt that appears only once in the current draft.",
      },
    },
  });
  assert.match(supported.messages[0]!.content!, /When the author asks to locate or jump to a passage/);

  const withoutHandler = planFor(["read_draft"]);
  assert.equal(withoutHandler.providerOptions?.tools?.some(tool => tool.function.name === "navigate_to_passage"), false);
  assert.doesNotMatch(withoutHandler.messages[0]!.content!, /navigate_to_passage/);
});

test("historical Writing does not mention absent draft or generation tools", () => {
  const assembly = buildAiNovelPromptAssembly({
    profile: "write_turn",
    agentProtocol: "pi-v1",
    appVersion: "1.9.0",
    messages,
    context: { suppliedTools: ["read_draft", "delete_chapter", "set_first_line_indent"] },
  });
  assert.doesNotMatch(assembly.messages[0]!.content!, /write_draft|advance_chapter|set_main_line/);
  assert.doesNotMatch(assembly.messages[0]!.content!, /read_draft_line/);
  assert.match(assembly.messages[0]!.content!, /copy chapterId, revisionId, rangeUnit, offset, and limit into read_draft/);
});

test("chapter switches preserve the Writing system prompt and tool definitions", () => {
  const suppliedTools = ["read_draft", "write_draft", "set_book_contract", "set_main_line", "ask_question", ...names];
  const planFor = (chapter: number) => buildAiNovelStreamRequestPlan({
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1",
    appVersion: "1.9.0",
    context: { suppliedTools },
    messages: [{ role: "user", content: `<system-reminder>\nCurrent chapter: ${chapter}\nLatest chapter: 10\n</system-reminder>\nContinue.` }],
  });
  const historical = planFor(4);
  const latest = planFor(10);
  assert.deepEqual(historical.providerOptions?.tools, latest.providerOptions?.tools);
  assert.deepEqual(historical.messages[0], latest.messages[0]);
  assert.doesNotMatch(historical.messages[0]!.content!, /only when the current chapter is the book's latest chapter|On the latest chapter, (when|if)/);
  assert.match(historical.messages[0]!.content!, /When the request is clear, update every affected Contract field and the MainLine/);
  assert.match(historical.messages[0]!.content!, /call exactly one ask_question before durable writes/);
  assert.match(historical.messages[0]!.content!, /Both next-chapter modes require the author to be on the latest chapter/);
  assert.notDeepEqual(historical.messages[1], latest.messages[1]);
});

test("Writing uses the book settings schema and preserves old client support", () => {
  const planFor = (name: string, appVersion = "1.9.0") => buildAiNovelStreamRequestPlan({
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1",
    appVersion,
    context: { suppliedTools: [name] },
    messages: [{ role: "user", content: "Turn off first-line indentation." }],
  });
  const current = planFor("update_book_settings", "2.0.0").providerOptions?.tools ?? [];
  assert.equal(current.length, 1);
  const schema = current[0]!.function.parameters as { properties: { patch: { properties: Record<string, { type: string }>; maxProperties: number } } };
  assert.equal(schema.properties.patch.properties.showParagraphMarks?.type, "boolean");
  assert.equal(schema.properties.patch.maxProperties, 1);
  const newTools = planFor("update_book_settings").providerOptions?.tools ?? [];
  assert.deepEqual(newTools.map(tool => tool.function.name), ["update_book_settings"]);
  assert.deepEqual(newTools[0]?.function.parameters, {
    type: "object",
    additionalProperties: false,
    required: ["patch"],
    properties: {
      patch: {
        type: "object",
        additionalProperties: false,
        minProperties: 1,
        properties: {
          firstLineIndent: { type: "boolean", description: "Indent the first line of each paragraph throughout the book." },
        },
      },
    },
  });
  assert.deepEqual(
    planFor("set_first_line_indent").providerOptions?.tools?.map(tool => tool.function.name),
    ["set_first_line_indent"],
  );
});

test("Writing page schemas require a boolean and a nonempty array of stable chapter IDs", () => {
  const schema = (name: string) => writingPageTools.find(tool => tool.name === name)!.inputSchema;
  assert.deepEqual(schema("set_first_line_indent").required, ["enabled"]);
  const fields = schema("set_first_line_indent").properties as Record<string, { type: string }>;
  assert.equal(fields.enabled?.type, "boolean");
  const deletion = schema("delete_chapter");
  assert.deepEqual(deletion.required, ["chapterIds"]);
  const ids = (deletion.properties as Record<string, {
    type: string; minItems: number; items: { type: string; minimum: number };
  }>).chapterIds!;
  assert.equal(ids.type, "array");
  assert.equal(ids.minItems, 1);
  assert.equal(ids.items.type, "integer");
  assert.equal(ids.items.minimum, 0);
  assert.equal(schema("advance_chapter").additionalProperties, false);
  assert.deepEqual(schema("advance_chapter").required, ["mode", "chapterId"]);
  const chapterFields = schema("advance_chapter").properties as Record<string, { type: string }>;
  assert.equal(chapterFields.mode?.type, "string");
  assert.equal(chapterFields.chapterId?.type, "integer");
  assert.deepEqual(schema("advance_chapter").properties?.mode, {
    type: "string", enum: ["create_next_and_generate", "create_next", "generate_latest"],
    description: "create_next_and_generate creates and writes the next chapter. create_next creates an empty next chapter. generate_latest generates the existing latest chapter without adding a chapter.",
  });
  assert.equal(chapterFields.authorRequirement?.type, "string");
});

test("Writing guidance distinguishes new chapters from edits and reads saved generation results", () => {
  const prompt = buildAiNovelPromptAssembly({
    profile: "write_turn",
    agentProtocol: "pi-v1",
    appVersion: "1.9.0",
    messages,
    context: { suppliedTools: ["advance_chapter", "write_draft", "read_draft", "read_writing_context"] },
  }).messages[0]!.content!;
  assert.match(prompt, /create_next to add an empty chapter/);
  assert.match(prompt, /generate_latest to generate the existing latest chapter/);
  assert.match(prompt, /recoveryChapter identifies the surviving latest chapter/);
  assert.match(prompt, /confirmation before replacing non-empty text/);
  assert.match(prompt, /chapter.chapterId and chapter.revisionId/);
  assert.match(prompt, /call read_writing_context with \{"section":"book_contract"\} for the current BookContract/);
  assert.match(prompt, /Use write_draft for a complete draft.*target chapterId/);
  assert.match(prompt, /read the chosen chapter before writing and use the chapterId from the read call/);
});

test("Writing uses one context reader for the three narrow reads since 1.9.0", () => {
  const suppliedTools = ["read_writing_context", "read_book_contract", "read_chapter_frame", "read_story_window", "read_current_brief"];
  const assemblyFor = (appVersion: string) => buildAiNovelPromptAssembly({
    profile: "write_turn", agentProtocol: "pi-v1", appVersion, messages,
    context: { suppliedTools },
  });
  const v2 = assemblyFor("1.9.0");
  assert.deepEqual(v2.tools.map(tool => tool.name), ["read_writing_context"]);
  const schema = v2.tools[0]!.inputSchema;
  assert.deepEqual(schema.properties?.section, {
    type: "string", enum: ["book_contract", "story_window", "current_brief"],
    description: "book_contract returns contract. story_window returns storyWindow. current_brief returns currentBrief. Omit for full Writing context.",
  });
  assert.equal(schema.required, undefined);
  const legacy = assemblyFor("1.8.0");
  assert.deepEqual(legacy.tools.map(tool => tool.name), suppliedTools);
  assert.deepEqual(legacy.tools[0]!.inputSchema.properties, {});
});

test("sparse tool declarations do not refer to unbound tools", () => {
  const prompt = buildAiNovelPromptAssembly({
    profile: "write_turn", agentProtocol: "pi-v1", appVersion: "1.9.0", messages,
    context: { suppliedTools: ["set_book_contract", "set_main_line"] },
  }).messages[0]!.content!;
  assert.doesNotMatch(prompt, /read_draft|write_draft|read_writing_context|ask_question|search_story_history|status succeeded/);
});

test("Writing V2 always uses its base and adds structural guidance only with both story tools", () => {
  const promptFor = (suppliedTools: string[]) => buildAiNovelStreamRequestPlan({
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1",
    appVersion: "1.9.0",
    context: { suppliedTools },
    messages,
  }).messages[0]!.content!;

  for (const tools of [[], ["set_book_contract"], ["set_main_line"], ["set_book_contract", "set_main_line"]]) {
    const prompt = promptFor(tools);
    assert.match(prompt, /^You are the writing assistant for OrangeWrite/);
    assert.match(prompt, /## Role/);
    assert.match(prompt, /## Output contract/);
    assert.equal(prompt.includes("## Structural-change protocol"), tools.length === 2);
    assert.equal(prompt.includes("set_book_contract.patch.extras"), tools.includes("set_book_contract"));
    assert.equal(prompt.includes("Use set_main_line only"), tools.includes("set_main_line"));
  }
});

test("Writing V2 omits the legacy title editor fallback", () => {
  const promptFor = (appVersion: string) => buildAiNovelPromptAssembly({
    profile: "write_turn", agentProtocol: "pi-v1", appVersion, messages,
    context: { suppliedTools: ["write_draft"] },
  }).messages[0]!.content!;

  assert.match(promptFor("1.8.0"), /direct the author to the chapter title editor/);
  assert.doesNotMatch(promptFor("1.9.0"), /chapter title editor|rename_chapter/);
});

test("Writing uses exact passage edits when the client supports edit_draft", () => {
  const plan = buildAiNovelStreamRequestPlan({
    scene: resolveAiNovelChatScene("write_turn"), appVersion: "1.9.0", agentProtocol: "pi-v1",
    messages, context: { suppliedTools: ["read_draft", "edit_draft", "write_draft", "rename_chapter"] },
  });
  assert.match(plan.messages[0]!.content!, /Use edit_draft for targeted changes.*batch disjoint replacements/);
  assert.match(plan.messages[0]!.content!, /Use write_draft for a complete draft or an explicitly requested full rewrite/);
  const tools = plan.providerOptions?.tools as Array<{
    function: {
      name: string;
      parameters: {
        required: string[];
        properties: {
          chapterId?: { type: string; minimum: number };
          rangeUnit?: { enum: string[] };
          offset?: { minimum: number };
          edits?: {
            type: string;
            minItems: number;
            items: { required: string[]; properties: { newText: { description: string } } };
          };
        };
      };
    };
  }>;
  const editParameters = tools.find(tool => tool.function.name === "edit_draft")!.function.parameters;
  assert.deepEqual(editParameters.required, ["chapterId", "edits"]);
  assert.equal(editParameters.properties.edits?.type, "array");
  assert.equal(editParameters.properties.edits?.minItems, 1);
  assert.deepEqual(editParameters.properties.edits?.items.required, ["oldText", "newText"]);
  assert.match(editParameters.properties.edits!.items.properties.newText.description, /To append.*unique ending passage/);
  const readParameters = tools.find(tool => tool.function.name === "read_draft")!.function.parameters;
  assert.deepEqual(readParameters.properties.rangeUnit?.enum, ["lines"]);
  assert.equal(readParameters.properties.offset?.minimum, 1);
  for (const name of ["read_draft", "edit_draft", "write_draft", "rename_chapter"]) {
    const parameters = tools.find(tool => tool.function.name === name)!.function.parameters;
    assert.ok(parameters.required.includes("chapterId"));
    assert.equal(parameters.properties.chapterId?.type, "integer");
    assert.equal(parameters.properties.chapterId?.minimum, 0);
  }
  const legacy = buildAiNovelPromptAssembly({
    profile: "write_turn", appVersion: "1.8.0", agentProtocol: "pi-v1", messages,
    context: { suppliedTools: ["read_draft", "edit_draft", "write_draft"] },
  });
  assert.doesNotMatch(JSON.stringify(legacy.tools.find(tool => tool.name === "write_draft")?.inputSchema), /"chapterId"/);
  const legacyRead = legacy.tools.find(tool => tool.name === "read_draft")!.inputSchema;
  assert.equal(legacyRead.required, undefined);
  assert.doesNotMatch(JSON.stringify(legacyRead), /"rangeUnit"/);
});

test("Writing uses a title-only tool and checks saved rules and source facts", () => {
  const assembly = buildAiNovelPromptAssembly({
    profile: "write_turn", appVersion: "1.9.0", agentProtocol: "pi-v1", messages,
    context: { suppliedTools: ["rename_chapter", "edit_draft", "write_draft", "read_draft", "set_book_contract"] },
  });
  const rename = assembly.tools.find(tool => tool.name === "rename_chapter")!;
  assert.deepEqual(rename.inputSchema.required, ["chapterId", "title"]);
  assert.deepEqual(Object.keys(rename.inputSchema.properties), ["title", "chapterId"]);
  const prompt = assembly.messages[0]!.content!;
  assert.match(prompt, /For a title-only change, use rename_chapter/);
  assert.match(prompt, /with the requested title and target chapterId/);
  assert.doesNotMatch(prompt, /full rewrite, or a chapter title change/);
  assert.match(prompt, /Compare the saved value in the set_book_contract result/);
  assert.match(prompt, /use read_draft for the relevant chapter or passage before asserting a fact/);
});

test("the model can stay in chat even when advance_chapter is the only tool", () => {
  const plan = buildAiNovelStreamRequestPlan({
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1",
    appVersion: "1.9.0",
    messages,
    context: { suppliedTools: ["advance_chapter"] },
  });
  assert.equal(plan.providerOptions?.tool_choice, "auto");
  const tools = plan.providerOptions?.tools as Array<{ function: { name: string } }>;
  assert.deepEqual(tools.map(tool => tool.function.name), ["advance_chapter"]);
  assert.doesNotMatch(plan.messages[0]!.content!, /read_draft|read_book_contract/);
});

test("optional search does not turn a mixed tool request into required generation", () => {
  const request = {
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1" as const,
    appVersion: "1.9.0",
    webSearchEnabled: true,
    messages,
    context: { suppliedTools: ["advance_chapter", "web_search"] },
  };
  const plan = buildAiNovelStreamRequestPlan(request);
  assert.equal(plan.providerOptions?.tool_choice, "auto");
  const tools = plan.providerOptions?.tools as Array<{ function: { name: string } }>;
  assert.deepEqual(tools.map(tool => tool.function.name), ["advance_chapter", "web_search"]);
  const oldClient = buildAiNovelStreamRequestPlan({ ...request, appVersion: "1.8.0" });
  const oldTools = oldClient.providerOptions?.tools as Array<{ function: { name: string } }>;
  assert.deepEqual(oldTools.map(tool => tool.function.name), ["web_search"]);
  assert.notEqual(oldClient.providerOptions?.tool_choice, "required");
});
