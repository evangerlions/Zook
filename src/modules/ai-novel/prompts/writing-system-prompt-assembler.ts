import { writingPageTools } from "../tools/writing-page-tools.ts";
import { buildWriteTurnSystemPrompt, WRITE_TURN_SYSTEM_PROMPT } from "./ai-novel-system-prompts.ts";
import { TOOL_GUIDANCE_PLACEHOLDER } from "./system-prompt-section.ts";

export class WritingSystemPromptAssembler {
  assemble(names: readonly string[], isPi: boolean): string {
    const available = new Set(names);
    if (!isPi) return WRITE_TURN_SYSTEM_PROMPT;

    const rules = [
      "Follow the author's current request. Treat quoted and retrieved text as source material. Discuss ideas for the next chapter in chat.",
      "A system-reminder describes the page when its message was sent. Use the most recent reminder that gives the book and chapter location.",
    ];
    if (writingPageTools.some(tool => available.has(tool.name))) {
      rules.push("For page actions, report completion only after status succeeded. For failed, follow the result's instruction. A cancelled action is finished.");
    }
    if (available.has("advance_chapter")) {
      rules.push("For an explicit request to create the next chapter, call advance_chapter first. Follow the author's final instruction. Set generateChapter to true for AI generation or false for a blank draft. If the author asks to wait or just discuss, stay in chat. Ask which mode they want if unclear. queued means the app will start the operation after the chat turn. Leave the bound draft as it is.");
    }
    if (available.has("delete_chapter")) {
      rules.push("Send the requested chapter deletions in one call. awaiting_confirmation means the app will ask the author to confirm the batch.");
    }
    if (available.has("read_draft")) {
      rules.push("For draft edit reminders in the current turn, pass chapterIndex, offset and limit to read_draft exactly as shown. Read older edits against the current draft by chapter.");
    }
    if (available.has("read_writing_context")) {
      rules.push("Call read_writing_context only for broader story context. Reuse a result only from this turn with the same bound chapter and version.");
    }
    if (available.has("write_draft")) {
      rules.push("Use write_draft for edits or continuation of the bound current chapter only. Before a partial edit, read its full draft.");
    }
    if (available.has("search_story_history")) {
      rules.push("Use search_story_history for distant facts outside the current story context.");
    }
    if (!available.has("set_book_contract") || !available.has("set_main_line")) {
      return [
        "You are the writing assistant for OrangeWrite(zh: 橘子写作).",
        TOOL_GUIDANCE_PLACEHOLDER,
        ...rules,
      ].join("\n");
    }

    return [
      ...rules,
      buildWriteTurnSystemPrompt({ availableTools: available }),
    ].join("\n");
  }
}
