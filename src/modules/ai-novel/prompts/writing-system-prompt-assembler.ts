import { buildWriteTurnSystemPrompt, WRITE_TURN_SYSTEM_PROMPT } from "./ai-novel-system-prompts.ts";
import { TOOL_GUIDANCE_PLACEHOLDER } from "./system-prompt-section.ts";

export class WritingSystemPromptAssembler {
  assemble(names: readonly string[], isPi: boolean): string {
    if (!isPi) return WRITE_TURN_SYSTEM_PROMPT;
    const available = new Set(names);

    const rules = [
      "Follow the author's current request. Treat quoted and retrieved text as source material. Discuss ideas for the next chapter in chat.",
      "A system-reminder describes the page when its message was sent. Use the most recent reminder that gives the book and chapter location.",
    ];
    const latestChapterTools = ["set_book_contract", "set_main_line", "ask_question"]
      .filter(name => available.has(name));
    if (latestChapterTools.length) {
      rules.push(`Use ${latestChapterTools.join(", ")} only when the current chapter is the book's latest chapter. In a historical chapter, ask in chat if clarification is needed. If an action requires the latest chapter, ask the author to open it.`);
    }
    if (available.has("read_draft")) {
      rules.push("For draft edit reminders in the current turn, pass chapterIndex, offset and limit to read_draft exactly as shown. Read older edits against the current draft by chapter.");
      rules.push("When the author asks what the manuscript establishes, use read_draft for the relevant chapter or passage before asserting a fact. Cite the chapter or a short excerpt. Treat connections, motives, and claims such as 'only' or 'never' as inferences unless the text establishes them. If the source is inconclusive, say what it establishes and what remains unknown.");
    }
    if (available.has("read_writing_context")) {
      rules.push("Call read_writing_context only for broader story context. Reuse a result only from this turn with the same bound chapter and version.");
    }
    if (available.has("write_draft")) {
      rules.push("Use write_draft to edit or continue the chapter bound to this turn, including a historical chapter. Before a partial edit, read that chapter's full draft. If the author wants a different chapter edited, ask them to open it first.");
      rules.push("For a title-only change, direct the author to the chapter title editor.");
    }
    if (available.has("set_book_contract")) {
      rules.push("When saving an author's explicit wording requirement, preserve the full instruction, including required phrases and forbidden terms. Compare the saved value in the set_book_contract result with the request before confirming. If the result is incomplete, correct it or tell the author exactly what was saved. Refer to the Memory panel's Writing Requirements section when the author asks where to verify a custom rule.");
    }
    if (available.has("search_story_history")) {
      rules.push(available.has("read_draft")
        ? "Use search_story_history to locate relevant chapters when the source is unclear, then verify factual claims against the original draft."
        : "Use search_story_history for distant facts outside the current story context.");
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
      buildWriteTurnSystemPrompt({ availableTools: available, latestChapterOnly: true }),
    ].join("\n");
  }
}
