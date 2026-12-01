import { defineAiNovelTool, type AiNovelToolDefinition } from "./ai-novel-tool-definition.ts";

const writingPageVisibility = { agentProtocol: "pi-v1", minAppVersion: "1.8.0" } as const;

export const writingPageTools: readonly AiNovelToolDefinition[] = [
  defineAiNovelTool({
    name: "advance_chapter",
    description: "Create and open the next chapter on the author’s explicit request. Choose whether to run the full AI generation workflow or create a blank draft.",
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
    description: "Set first-line indentation for the entire book.",
    visibility: writingPageVisibility,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["enabled"],
      properties: {
        enabled: { type: "boolean", description: "True turns indentation on. False turns it off." },
      },
    },
  }),
  defineAiNovelTool({
    name: "delete_chapter",
    description: "Request deletion of the chapters explicitly named by the author. Pass all targets in one call. If candidates are returned, ask which chapter they mean. The app confirms the entire batch and keeps at least one chapter.",
    visibility: writingPageVisibility,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["chapters"],
      properties: {
        chapters: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              chapterIndex: { type: "integer", minimum: 1, description: "One-based chapter number." },
              title: { type: "string", minLength: 1, description: "Exact chapter title." },
            },
            oneOf: [{ required: ["chapterIndex"] }, { required: ["title"] }],
          },
        },
      },
    },
  }),
];
