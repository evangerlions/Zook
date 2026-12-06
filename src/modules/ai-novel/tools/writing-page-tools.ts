import { defineAiNovelTool, type AiNovelToolDefinition } from "./ai-novel-tool-definition.ts";

import { writingChapterId } from "./writing-tools.ts";

const writingPageVisibility = { agentProtocol: "pi-v1", minAppVersion: "1.9.0" } as const;

export const writingPageTools: readonly AiNovelToolDefinition[] = [
  defineAiNovelTool({
    name: "advance_chapter",
    description: "Use this tool when the author explicitly asks to create a chapter or generate a full draft. create_next adds a blank chapter. create_next_and_generate adds a chapter and writes its draft. generate_latest writes or replaces the draft of the existing latest chapter. Both generation modes run the full workflow and can take a while.",
    visibility: writingPageVisibility,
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
  defineAiNovelTool({
    name: "update_book_settings",
    description: "Update the requested settings for the whole book. Set firstLineIndent to true to indent the start of every paragraph or false to remove indentation.",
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
          properties: {
            firstLineIndent: { type: "boolean", description: "Indent the first line of each paragraph throughout the book." },
          },
        },
      },
    },
  }),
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
