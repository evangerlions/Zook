import assert from "node:assert/strict";
import test from "node:test";

import { buildAiNovelStreamRequestPlan } from "../../src/modules/ai-novel/ai-novel-chat-request-plan.ts";
import { resolveAiNovelChatScene } from "../../src/modules/ai-novel/ai-novel-llm-scenes.ts";
import { buildAiNovelPromptAssembly } from "../../src/modules/ai-novel/ai-novel-llm-prompts.ts";
import { writingPageTools } from "../../src/modules/ai-novel/tools/writing-page-tools.ts";

const names = writingPageTools.map(tool => tool.name);
const messages = [{ role: "user" as const, content: "Generate the next chapter." }];
const context = { suppliedTools: ["read_draft", ...names] };

test("page tools require Writing Pi, a supported release and the app handler", () => {
  const request = { profile: "write_turn" as const, messages, context, agentProtocol: "pi-v1" as const };
  for (const appVersion of [undefined, "bad", "1.7.9"]) {
    const assembly = buildAiNovelPromptAssembly({ ...request, appVersion });
    assert.deepEqual(assembly.tools.map(tool => tool.name), ["read_draft"]);
    assert.doesNotMatch(assembly.messages[0]!.content!, /awaiting_confirmation/);
  }
  const supported = buildAiNovelPromptAssembly({ ...request, appVersion: "1.8.0+1080000" });
  assert.deepEqual(new Set(supported.tools.map(tool => tool.name)), new Set(context.suppliedTools));
  assert.match(supported.messages[0]!.content!, /awaiting_confirmation/);
  assert.match(supported.messages[0]!.content!, /call advance_chapter first/);

  for (const profile of ["chapter_draft", "history_chapter_qa"] as const) {
    const assembly = buildAiNovelPromptAssembly({ ...request, profile, appVersion: "1.8.0" });
    assert.equal(assembly.tools.some(tool => names.includes(tool.name)), false);
  }
  assert.equal(buildAiNovelPromptAssembly({
    ...request, agentProtocol: undefined, appVersion: "1.8.0",
  }).tools.some(tool => names.includes(tool.name)), false);
  assert.equal(buildAiNovelPromptAssembly({
    ...request, context: { suppliedTools: ["set_first_line_indent"] }, appVersion: "1.8.0",
  }).messages[0]!.content!.includes("awaiting_confirmation"), false);
});

test("historical Writing does not mention absent draft or generation tools", () => {
  const assembly = buildAiNovelPromptAssembly({
    profile: "write_turn",
    agentProtocol: "pi-v1",
    appVersion: "1.8.0",
    messages,
    context: { suppliedTools: ["read_draft", "delete_chapter", "set_first_line_indent"] },
  });
  assert.doesNotMatch(assembly.messages[0]!.content!, /write_draft|advance_chapter|set_main_line/);
  assert.match(assembly.messages[0]!.content!, /pass chapterIndex, offset and limit to read_draft exactly as shown/);
});

test("Writing page schemas require a boolean and a nonempty array of delete locators", () => {
  const schema = (name: string) => writingPageTools.find(tool => tool.name === name)!.inputSchema;
  assert.deepEqual(schema("set_first_line_indent").required, ["enabled"]);
  const fields = schema("set_first_line_indent").properties as Record<string, { type: string }>;
  assert.equal(fields.enabled?.type, "boolean");
  const deletion = schema("delete_chapter");
  assert.deepEqual(deletion.required, ["chapters"]);
  const chapters = (deletion.properties as Record<string, {
    type: string; minItems: number; items: { oneOf: unknown };
  }>).chapters!;
  assert.equal(chapters.type, "array");
  assert.equal(chapters.minItems, 1);
  assert.deepEqual(chapters.items.oneOf, [
    { required: ["chapterIndex"] }, { required: ["title"] },
  ]);
  assert.equal(schema("advance_chapter").additionalProperties, false);
  assert.deepEqual(schema("advance_chapter").required, ["generateChapter"]);
  const chapterFields = schema("advance_chapter").properties as Record<string, { type: string }>;
  assert.equal(chapterFields.generateChapter?.type, "boolean");
  assert.equal(chapterFields.authorRequirement?.type, "string");
});

test("sparse tool declarations do not refer to unbound tools", () => {
  const prompt = buildAiNovelPromptAssembly({
    profile: "write_turn", agentProtocol: "pi-v1", appVersion: "1.8.0", messages,
    context: { suppliedTools: ["set_book_contract", "set_main_line"] },
  }).messages[0]!.content!;
  assert.doesNotMatch(prompt, /read_draft|write_draft|read_writing_context|ask_question|search_story_history|status succeeded/);
});

test("the model can stay in chat even when advance_chapter is the only tool", () => {
  const plan = buildAiNovelStreamRequestPlan({
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1",
    appVersion: "1.8.0",
    messages,
    context: { suppliedTools: ["advance_chapter"] },
  });
  assert.equal(plan.providerOptions?.tool_choice, "auto");
  const tools = plan.providerOptions?.tools as Array<{ function: { name: string } }>;
  assert.deepEqual(tools.map(tool => tool.function.name), ["advance_chapter"]);
});

test("optional search does not turn a mixed tool request into required generation", () => {
  const request = {
    scene: resolveAiNovelChatScene("write_turn"),
    agentProtocol: "pi-v1" as const,
    appVersion: "1.8.0",
    webSearchEnabled: true,
    messages,
    context: { suppliedTools: ["advance_chapter", "web_search"] },
  };
  const plan = buildAiNovelStreamRequestPlan(request);
  assert.equal(plan.providerOptions?.tool_choice, "auto");
  const tools = plan.providerOptions?.tools as Array<{ function: { name: string } }>;
  assert.deepEqual(tools.map(tool => tool.function.name), ["advance_chapter", "web_search"]);
  const oldClient = buildAiNovelStreamRequestPlan({ ...request, appVersion: "1.7.9" });
  assert.notEqual(oldClient.providerOptions?.tool_choice, "required");
});
