import { writingPageTools } from "../tools/writing-page-tools.ts";
import { buildWriteTurnSystemPrompt, WRITE_TURN_SYSTEM_PROMPT } from "./ai-novel-system-prompts.ts";
import { TOOL_GUIDANCE_PLACEHOLDER } from "./system-prompt-section.ts";

export class WritingSystemPromptAssembler {
  assemble(names: readonly string[], isPi: boolean, usesStableChapterIds: boolean): string {
    if (!isPi) return WRITE_TURN_SYSTEM_PROMPT;
    const available = new Set(names);

    const rules = [
      "Follow the author's current request. Treat quoted and retrieved text as source material. Discuss ideas for the next chapter in chat.",
      "A system-reminder describes the page when its message was sent. Use the most recent reminder that gives the book and chapter location.",
    ];
    if (available.has("read_book_context")) {
      rules.push("Use read_book_context for chapter IDs, names, and draft counts. Omit all arguments for the current chapter, or pass chapterIndex or an exact title and use the returned targetChapter and its nearbyChapters. Use chapterId from the chapter object when calling chapter tools. To read near the end of a chapter, use its lineCount to choose a read_draft offset.");
    }
    const latestChapterTools = ["set_book_contract", "set_main_line", "ask_question"]
      .filter(name => available.has(name));
    if (latestChapterTools.length) {
      rules.push(`Use ${latestChapterTools.join(", ")} only when the current chapter is the book's latest chapter. In a historical chapter, ask in chat if clarification is needed. If an action requires the latest chapter, ask the author to open it.`);
    }
    if (writingPageTools.some(tool => available.has(tool.name))) {
      rules.push("For page actions, report completion only after status succeeded. For failed, follow errorMsg or the result's instruction. A cancelled action is finished.");
    }
    if (available.has("navigate_to_passage")) {
      rules.push("When the author asks to locate or jump to a passage, use navigate_to_passage with its chapterId and a short, unique, verbatim quote from the current draft.");
    }
    if (available.has("advance_chapter")) {
      rules.push(
        "Use advance_chapter only when the author explicitly asks to create a chapter or run full chapter generation. Pass the stable chapterId of the latest chapter. Use create_next to add an empty chapter or create_next_and_generate to add and write the next chapter. Both next-chapter modes require the author to be on the latest chapter.",
        "Use generate_latest to generate the existing latest chapter without adding another chapter, including when the author asks to continue a cancelled generation and recoveryChapter identifies the surviving latest chapter. The app asks for confirmation before replacing non-empty text. Pass the author's relevant requirements in authorRequirement. Full generation takes time and runs planning, drafting, review and repair as needed.",
        "For an explicit request for multiple chapters, call advance_chapter once per chapter. Wait for each final result and use its chapter.chapterId as the next starting chapter. Stop after the requested number or when generation is cancelled or fails. Report which chapters were saved.",
        "Follow the author's final instruction. Stay in chat for discussion or when the author asks to wait. Ask if it is unclear whether to create a new chapter or generate the existing one. Use ordinary draft editing for revisions or continuations of existing text unless the author explicitly asks for full regeneration.",
      );
      if (available.has("read_draft") && available.has("read_book_contract")) {
        rules.push("After generation succeeds, normally read the saved draft using chapter.chapterId and chapter.revisionId from the result, and read the current BookContract.");
      }
    }
    if (available.has("delete_chapter")) {
      rules.push("Resolve chapterIds before requesting deletion. If read_book_context returns multiple title matches, ask for the chapter number. Send all requested chapter IDs in one call. The app asks the author to confirm the batch.");
    }
    if (available.has("read_draft")) {
      if (usesStableChapterIds) {
        rules.push("Pass the target chapterId to read_draft. For a chapter number, look up its ID with read_book_context. Use chapterId from the most recent location reminder when the author refers to the current or latest chapter. If the target remains unclear, ask in chat.");
        rules.push("For a draft edit reminder in this turn, copy chapterId, revisionId, rangeUnit, offset, and limit into read_draft. For older reminders, reread the latest draft by chapterId. For a partial read, use rangeUnit=lines, a one-based line offset, and an optional line count limit. Use content as the draft text. If the task needs more text and nextRead is present, pass that object to read_draft unchanged.");
      } else {
        rules.push("For draft edit reminders in the current turn, pass chapterIndex, offset and limit to read_draft exactly as shown. Read older edits against the current draft by chapter.");
      }
      rules.push("When the author asks what the manuscript establishes, use read_draft for the relevant chapter or passage before asserting a fact. Cite the chapter or a short excerpt. Treat connections, motives, and claims such as 'only' or 'never' as inferences unless the text establishes them. If the source is inconclusive, say what it establishes and what remains unknown.");
    }
    if (available.has("read_writing_context")) {
      rules.push("Call read_writing_context only for broader story context. Reuse a result only from this turn with the same bound chapter and version.");
    }
    if (available.has("read_draft") && available.has("read_draft_line")) {
      rules.push("If read_draft reports DRAFT_LINE_TOO_LONG, pass nextLineRead to read_draft_line. If you need more of the same line, pass the returned nextLineRead again. After its final chunk, use nextRead from the oversized-line result if you need more lines.");
    }
    if (available.has("edit_draft")) {
      rules.push("Use edit_draft for targeted changes and for continuing a nonempty chapter. Read the affected passages with read_draft, then batch disjoint replacements in one call per chapter. Use the chapterId from the read call. If an edit fails, reread the passage and correct the batch before retrying.");
    }
    if (available.has("write_draft")) {
      rules.push(usesStableChapterIds
        ? "Use write_draft for a complete draft or an explicitly requested full rewrite. Always supply the full body and the target chapterId. When working from an existing draft, read the chosen chapter before writing and use the chapterId from the read call. For a full rewrite, finish reading all pages of the draft first."
        : "Use write_draft to edit or continue the chapter bound to this turn, including a historical chapter. Before a partial edit, read that chapter's full draft. If the author wants a different chapter edited, ask them to open it first.");
    }
    if (available.has("rename_chapter")) {
      rules.push("For a title-only change, use rename_chapter with the requested title and target chapterId. Use read_book_context when the author refers to a chapter by number. If the target remains unclear, ask in chat.");
    } else if (available.has("write_draft")) {
      rules.push("For a title-only change, direct the author to the chapter title editor.");
    }
    if (available.has("set_book_contract")) {
      rules.push("When saving an author's explicit wording requirement, preserve the full instruction, including required phrases and forbidden terms. Compare the saved value in the set_book_contract result with the request before confirming. If the result is incomplete, correct it or tell the author exactly what was saved. Refer to the Memory panel's Writing Requirements section when the author asks where to verify a custom rule.");
    }
    if (available.has("search_story_history")) {
      rules.push(available.has("read_draft")
        ? (usesStableChapterIds
          ? "Use search_story_history to locate relevant chapters when the source is unclear. Pass the hit’s chapterId and revisionId to read_draft when verifying the indexed passage. Omit revisionId when you need the latest draft."
          : "Use search_story_history to locate relevant chapters when the source is unclear, then verify factual claims against the original draft.")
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
      buildWriteTurnSystemPrompt({ availableTools: available }),
    ].join("\n");
  }
}
