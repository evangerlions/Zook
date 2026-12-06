import { defineAiNovelTool, type AiNovelToolDefinition } from "./ai-novel-tool-definition.ts";

export const legacyWritingContextToolNames = new Set([
  "read_book_contract",
  "read_story_window",
  "read_current_brief",
  "read_chapter_frame",
]);

export const writingPageContextTool = defineAiNovelTool({
  name: "read_writing_context",
  description: "Read the bound chapter's full Writing context. Pass section to read only the book contract, recent story window, or chapter brief. For indentation, use firstLineIndentEnabled when present in the full result.",
  visibility: { agentProtocol: "pi-v1", minAppVersion: "1.9.0" },
  writingPrompt: [
    {
        text: "Use read_writing_context with section when you need just one part. Omit arguments for broader story context. Reuse a full result only from this turn with the same bound chapter and version.",
    },
  ],
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      section: {
        type: "string",
        enum: ["book_contract", "story_window", "current_brief"],
        description: "book_contract returns contract. story_window returns storyWindow. current_brief returns currentBrief. Omit for full Writing context.",
      },
    },
  },
});

export const contextReadTools: AiNovelToolDefinition[] = [
  defineAiNovelTool({
    name: "read_book_context",
    description: "Read the book title, chapter count, and chapter details. currentChapter is where the author sent the message. isLatestChapter refers to that chapter. If chapterIndex or an exact title is supplied, targetChapter is the requested chapter and nearbyChapters surrounds it. The current, latest, target, and up to three nearby chapters include IDs, titles, saved revision IDs, character and line counts, and whether their drafts are blank.",
    visibility: { agentProtocol: "pi-v1", minAppVersion: "1.9.0" },
    writingPrompt: [
      {
        text: "Use read_book_context for chapter IDs, names, and draft counts. Omit all arguments for the current chapter, or pass chapterIndex or an exact title and use the returned targetChapter and its nearbyChapters. Use chapterId from the chapter object when calling chapter tools.",
      },
      {
        text: "To read near the end of a chapter, use its lineCount to choose a read_draft offset.",
        requiresTools: ["read_draft"],
      },
    ],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        chapterIndex: { type: "integer", minimum: 1, description: "One-based chapter number. Supply chapterIndex or title, or omit both for the current chapter." },
        title: { type: "string", minLength: 1, description: "Exact chapter title. If several match, the result lists the candidates." },
      },
    },
  }),
  defineAiNovelTool({
    name: "read_writing_context",
    description: "Read the bound chapter's draft, goal, book plan and recent story context. For indentation, use firstLineIndentEnabled when present.",
    visibility: {},
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  }),
  defineAiNovelTool({
    name: "read_book_contract",
    description: "Read the current book contract fragment.",
    visibility: {},
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  }),
  defineAiNovelTool({
    name: "read_main_line",
    description: "Read the current main-line fragment.",
    visibility: {},
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  }),
  defineAiNovelTool({
    name: "read_chapter_frame",
    description: "Read the current chapter frame.",
    visibility: {},
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  }),
  defineAiNovelTool({
    name: "read_story_window",
    description: "Read the default continuity window around the current chapter.",
    visibility: {},
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  }),
  defineAiNovelTool({
    name: "read_current_brief",
    description: "Read the current next-chapter brief.",
    visibility: {},
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {}
    }
  }),
];

export const readDraftTool = defineAiNovelTool({
  name: "read_draft",
  description: "Read a chapter draft. Defaults to the bound current chapter; pass chapterIndex to read another chapter in the same book.",
  visibility: {},
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      chapterIndex: { type: "integer", minimum: 1 },
      offset: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1 },
    }
  }
});

export const storyHistoryTools: AiNovelToolDefinition[] = [
  defineAiNovelTool({
    name: "search_story_history",
    description: "Search distant accepted story history by query.",
    visibility: {},
    writingPrompt: [
      {
        text: "Use search_story_history to locate relevant chapters when the source is unclear.",
      },
      {
        text: "Pass the hit’s chapterId and revisionId to read_draft when verifying the indexed passage. Omit revisionId when you need the latest draft.",
        requiresTools: ["read_draft"],
      },
    ],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["query"],
      properties: {
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 10 },
      }
    }
  }),
];

export const READ_TOOL = defineAiNovelTool({
  name: "read",
  description: "Read text from an approved virtual Skill path.",
  visibility: {
    agentProtocol: "pi-v1",
    requiresSkills: true
  },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["path"],
    properties: {
      path: {
        type: "string",
        description: "Exact virtual path from the approved Skill catalog or its referenced files.",
      },
      offset: { type: "integer", minimum: 1 },
      limit: { type: "integer", minimum: 1 },
    }
  }
});
