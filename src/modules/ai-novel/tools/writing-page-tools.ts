import { defineAiNovelTool, type AiNovelToolDefinition } from "./ai-novel-tool-definition.ts";

import { writingChapterId } from "./writing-tools.ts";

const writingPageVisibility = { agentProtocol: "pi-v1", minAppVersion: "1.9.0" } as const;

export const writingPageTools: readonly AiNovelToolDefinition[] = [
  defineAiNovelTool({
    name: "advance_chapter",
    description: "Create and open the next chapter on the author’s explicit request, only while the author is on the book’s latest chapter. Choose whether to run the full AI generation workflow or create a blank draft.",
    visibility: writingPageVisibility,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["generateChapter"],
      properties: {
        generateChapter: { type: "boolean", description: "True runs the time-consuming AI generation workflow. False creates a blank chapter without AI generation." },
        authorRequirement: { type: "string", minLength: 1, description: "When generating, copy the author's stated requirements. Omit when absent or creating a blank draft." },
      },
    },
  }),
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
