import { defineAiNovelTool, type AiNovelToolDefinition } from "./ai-novel-tool-definition.ts";

import { writingChapterId } from "./writing-tools.ts";

const writingPageVisibility = { agentProtocol: "pi-v1", minAppVersion: "1.9.0" } as const;

function bookSettingsTool(marks: boolean): AiNovelToolDefinition {
  return defineAiNovelTool({
    name: "update_book_settings",
    description: marks
      ? "Change one setting per call at the author's request. firstLineIndent reformats this book. showParagraphMarks only shows or hides return arrows on this device across books. Never edit the draft to change mark visibility."
      : "Update the requested settings for the whole book. Set firstLineIndent to true to indent the start of every paragraph or false to remove indentation.",
    visibility: writingPageVisibility,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["patch"],
      properties: {
        patch: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          ...(marks ? { maxProperties: 1 } : {}),
          properties: {
            ...(marks ? { showParagraphMarks: { type: "boolean", description: "Display line break marks (↵) in the editor." } } : {}),
            firstLineIndent: { type: "boolean", description: "Indent the first line of each paragraph throughout the book." },
          },
        },
      },
    },
  });
}

export const editorSettingsTool = bookSettingsTool(true);

export const writingPageTools: readonly AiNovelToolDefinition[] = [
  defineAiNovelTool({
    name: "advance_chapter",
    description: "Use this tool when the author explicitly asks to create a chapter or generate a full draft. create_next adds a blank chapter. create_next_and_generate adds a chapter and writes its draft. generate_latest writes or replaces the draft of the existing latest chapter. Both generation modes run the full workflow and can take a while.",
    visibility: writingPageVisibility,
    writingPrompt: [
      {
        text: "Use advance_chapter only when the author explicitly asks to create a chapter or run full chapter generation. Pass the stable chapterId of the latest chapter. Use create_next to add an empty chapter or create_next_and_generate to add and write the next chapter. Both next-chapter modes require the author to be on the latest chapter.",
      },
      {
        text: "Use generate_latest to generate the existing latest chapter without adding another chapter, including when the author asks to continue a cancelled generation and recoveryChapter identifies the surviving latest chapter. The app asks for confirmation before replacing non-empty text. Pass the author's relevant requirements in authorRequirement. Full generation takes time and runs planning, drafting, review and repair as needed.",
      },
      {
        text: "For an explicit request for multiple chapters, call advance_chapter once per chapter. Wait for each final result and use its chapter.chapterId as the next starting chapter. Stop after the requested number or when generation is cancelled or fails. Report which chapters were saved.",
      },
      {
        text: "Follow the author's final instruction. Stay in chat for discussion or when the author asks to wait. Ask if it is unclear whether to create a new chapter or generate the existing one. Use ordinary draft editing for revisions or continuations of existing text unless the author explicitly asks for full regeneration.",
      },
      {
        text: 'After generation succeeds, normally read the saved draft using chapter.chapterId and chapter.revisionId from the result, and call read_writing_context with {"section":"book_contract"} for the current BookContract.',
        requiresTools: ["read_draft", "read_writing_context"],
      },
    ],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["mode", "chapterId"],
      properties: {
        mode: {
          type: "string",
          enum: ["create_next_and_generate", "create_next", "generate_latest"],
          description: "create_next_and_generate creates and writes the next chapter. create_next creates an empty next chapter. generate_latest generates the existing latest chapter without adding a chapter.",
        },
        chapterId: { ...writingChapterId, description: "ID of the book’s latest chapter. This is the starting chapter for next-chapter modes and the target for generate_latest." },
        authorRequirement: { type: "string", minLength: 1, description: "When generating, copy the author's stated requirements. Omit when absent or using create_next." },
      },
    },
  }),
  defineAiNovelTool({
    name: "navigate_to_passage",
    description: "Open a chapter and highlight a passage from its draft.",
    visibility: writingPageVisibility,
    writingPrompt: [
      {
        text: "When the author asks to locate or jump to a passage, use navigate_to_passage with its chapterId and a short, unique, verbatim quote from the current draft.",
      },
    ],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["chapterId", "quote"],
      properties: {
        chapterId: writingChapterId,
        quote: {
          type: "string", minLength: 1, maxLength: 2048,
          description: "A short exact excerpt that appears only once in the current draft.",
        },
      },
    },
  }),
  bookSettingsTool(false),
  // Kept for installed clients that still supply the original tool name.
  defineAiNovelTool({
    name: "set_first_line_indent",
    description: "Set whether the first line of each body paragraph starts with an indent in every chapter of this book. For example, 'Indent the start of every paragraph in this book' means enabled=true, and an English paragraph starting with 'The door opened.' will start with four spaces before 'The'.",
    visibility: writingPageVisibility,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["enabled"],
      properties: {
        enabled: { type: "boolean", description: "True adds the paragraph-start indent. False removes it." },
      },
    },
  }),
  defineAiNovelTool({
    name: "delete_chapter",
    description: "Request deletion of the chapters explicitly named by the author. Look up their chapter IDs and pass all IDs in one call. The app confirms the entire batch and keeps at least one chapter.",
    visibility: writingPageVisibility,
    writingPrompt: [
      {
        text: "Resolve chapterIds before requesting deletion. Send all requested chapter IDs in one call. The app asks the author to confirm the batch.",
      },
      {
        text: "If read_book_context returns multiple title matches, ask for the chapter number.",
        requiresTools: ["read_book_context"],
      },
    ],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["chapterIds"],
      properties: {
        chapterIds: {
          type: "array",
          minItems: 1,
          items: writingChapterId,
        },
      },
    },
  }),
];
