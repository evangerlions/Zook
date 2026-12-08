import { defineAiNovelTool, type AiNovelToolDefinition } from "./ai-novel-tool-definition.ts";
import { bookScaleSchema } from "./writing-artifact-schemas.ts";
import { readDraftTool } from "./context-tools.ts";

export const writeStateTools: AiNovelToolDefinition[] = [
  defineAiNovelTool({
    name: "set_book_contract",
    description: "Patch durable premise-based book contract fields.",
    visibility: {},
    writingPrompt: [
      {
        text: "When saving an author's explicit wording requirement, preserve the full instruction, including required phrases and forbidden terms. Compare the saved value in the set_book_contract result with the request before confirming. If the result is incomplete, correct it or tell the author exactly what was saved. Refer to the Memory panel's Writing Requirements section when the author asks where to verify a custom rule.",
      },
    ],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["patch", "reason"],
      properties: {
        patch: {
          type: "object",
          additionalProperties: false,
          properties: {
            storyPromise: { type: "string" },
            storyAnchors: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["label", "role", "rules"],
                properties: {
                  label: { type: "string" },
                  name: {
                    type: "string",
                    description: "Concrete character name when this anchor represents a named character. For protagonist anchors, use the real name/alias, not pronouns such as 我/I.",
                  },
                  role: { type: "string" },
                  rules: { type: "array", items: { type: "string" } },
                },
              },
            },
            focalization: { type: "string" },
            startState: { type: "string" },
            trigger: { type: "string" },
            drive: {
              type: "object",
              additionalProperties: false,
              properties: {
                mode: { type: "string" },
                object: { type: "string" },
              },
            },
            pressureSources: { type: "array", items: { type: "string" } },
            stakes: {
              type: "object",
              additionalProperties: false,
              properties: {
                external: { type: "string" },
                relational: { type: "string" },
                internal: { type: "string" },
              },
            },
            worldConstraints: { type: "array", items: { type: "string" } },
            changeHorizon: { type: "string" },
            scale: {
              ...bookScaleSchema,
            },
            language: { type: "string" },
            toneRegister: { type: "string" },
            extras: {
              type: "object",
              description: "Patch the author's durable custom requirements. Omitted entries are preserved; set an existing key to null only when the author removes it.",
            },
            readiness: { type: "number" },
          },
        },
        reason: { type: "string" },
      }
    }
  }),
  defineAiNovelTool({
    name: "set_main_line",
    description: "Patch the user-confirmed rolling MainLine plan.",
    visibility: {},
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["patch", "reason"],
      properties: {
        patch: {
          type: "object",
          additionalProperties: false,
          properties: {
            revisionId: { type: "string" },
            title: { type: "string" },
            summary: { type: "string" },
            arcPromise: { type: "string" },
            arcRules: { type: "array", items: { type: "string" } },
            startChapterIndex: { type: "integer", minimum: 1 },
            endChapterIndex: { type: "integer", minimum: 1 },
            beats: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: [
                  "id",
                  "chapterIndex",
                  "goal",
                  "mustCover",
                  "forbidden",
                  "change",
                  "endBoundary",
                  "endingOpenQuestion",
                ],
                properties: {
                  id: { type: "string" },
                  chapterIndex: { type: "integer", minimum: 1 },
                  goal: { type: "string" },
                  mustCover: { type: "array", items: { type: "string" } },
                  forbidden: { type: "array", items: { type: "string" } },
                  change: { type: "string" },
                  endBoundary: { type: "string" },
                  endingOpenQuestion: { type: "string" },
                },
              },
            },
          },
        },
        reason: { type: "string" },
      }
    }
  }),
];

export const writeDraftTool = defineAiNovelTool({
  name: "write_draft",
  description: "Save a full replacement of the bound chapter only. Use for edits or continuation of that chapter.",
  visibility: {},
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["content"],
    properties: {
      title: { type: "string" },
      content: { type: "string" },
      disableMdClean: {
        type: "boolean",
        description: "Markdown cleanup is enabled by default. Set literal true only when the author explicitly requests preserving literal Markdown syntax.",
      },
    }
  }
});

export const writingChapterId = { type: "integer", minimum: 0, description: "Stable chapter ID from read_book_context or search_story_history." };

const draftRevisionId = { type: "string", minLength: 1, description: "Saved revision ID from the reminder or previous read." };

export const chapterTargetedReadDraftTool = defineAiNovelTool({
  ...readDraftTool,
  description: "Read complete lines from a chapter. The JSON result contains content, revisionId, nextRead, and errorMsg. Copy nextRead to continue the same revision. Use rangeUnit: lines with offset or limit. Returns up to 2,000 lines or 50 KiB of UTF-8 text.",
  writingPrompt: [
    {
      text: "Pass the target chapterId to read_draft. Use chapterId from the most recent location reminder when the author refers to the current or latest chapter. If the target remains unclear, ask in chat.",
    },
    {
      text: "For a chapter number, look up its ID with read_book_context.",
      requiresTools: ["read_book_context"],
    },
    {
      text: "For a draft edit reminder in this turn, copy chapterId, revisionId, rangeUnit, offset, and limit into read_draft. For older reminders, reread the latest draft by chapterId. For a partial read, use rangeUnit=lines, a one-based line offset, and an optional line count limit. Use content as the draft text. If the task needs more text and nextRead is present, pass that object to read_draft unchanged.",
    },
    {
      text: "When the author asks what the manuscript establishes, use read_draft for the relevant chapter or passage before asserting a fact. Cite the chapter or a short excerpt. Treat connections, motives, and claims such as 'only' or 'never' as inferences unless the text establishes them. If the source is inconclusive, say what it establishes and what remains unknown.",
    },
    {
      text: "If read_draft reports DRAFT_LINE_TOO_LONG, pass nextLineRead to read_draft_line. If you need more of the same line, pass the returned nextLineRead again. After its final chunk, use nextRead from the oversized-line result if you need more lines.",
      requiresTools: ["read_draft_line"],
    },
  ],
  inputSchema: {
    ...readDraftTool.inputSchema,
    required: ["chapterId"],
    properties: {
      chapterId: writingChapterId,
      revisionId: draftRevisionId,
      rangeUnit: { type: "string", enum: ["lines"], description: "Pass lines when using offset or limit." },
      offset: { type: "integer", minimum: 1, description: "One-based line number to start reading from. Defaults to 1." },
      limit: { type: "integer", minimum: 1, description: "Maximum number of lines to read. Omit to use the response limits." },
    },
  },
});

export const readDraftLineTool = defineAiNovelTool({
  name: "read_draft_line",
  description: "Read an oversized line in chunks when read_draft suggests this tool in errorMsg. Copy nextLineRead from that result. Copy the returned nextLineRead to continue on the same line.",
  visibility: { agentProtocol: "pi-v1", minAppVersion: "1.9.0" },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["chapterId", "revisionId", "line"],
    properties: {
      chapterId: writingChapterId,
      revisionId: draftRevisionId,
      line: { type: "integer", minimum: 1, description: "One-based line from the read_draft error." },
      columnOffset: { type: "integer", minimum: 0, description: "Zero-based UTF-16 offset within the line. Start at 0 or copy the previous nextColumnOffset." },
    },
  },
});

export const editDraftTool = defineAiNovelTool({
  name: "edit_draft",
  description: "Replace one or more passages in a chapter. Each oldText must match exactly once in the latest saved draft. Merge overlapping changes. Saves the batch as one revision and returns the edit count and first edited line.",
  visibility: { agentProtocol: "pi-v1", minAppVersion: "1.9.0" },
  writingPrompt: [
    {
      text: "Use edit_draft for targeted changes and for continuing a nonempty chapter, and batch disjoint replacements in one call per chapter.",
    },
    {
      text: "Read the affected passages with read_draft and use the chapterId from the read call. If an edit fails, reread the passage and correct the batch before retrying.",
      requiresTools: ["read_draft"],
    },
  ],
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["chapterId", "edits"],
    properties: {
      edits: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["oldText", "newText"],
          properties: {
            oldText: { type: "string", minLength: 1, description: "Exact text from the original draft, including whitespace and line breaks. Use enough context to match once." },
            newText: { type: "string", description: "Plain-text replacement. Use an empty string to delete. To append, copy a unique ending passage into oldText and use that passage plus the continuation as newText. For example, oldText: 'The lantern went out.' and newText: 'The lantern went out.\\n\\nFootsteps drew closer.'." },
          },
        },
      },
      chapterId: writingChapterId,
    },
  },
});

export const chapterTargetedWriteDraftTool = defineAiNovelTool({
  ...writeDraftTool,
  description: "Save the full body of the specified chapter in the current book.",
  writingPrompt: [
    {
      text: "Use write_draft for a complete draft or an explicitly requested full rewrite. Always supply the full body and the target chapterId.",
    },
    {
      text: "When working from an existing draft, read the chosen chapter before writing and use the chapterId from the read call. For a full rewrite, finish reading all pages of the draft first.",
      requiresTools: ["read_draft"],
    },
  ],
  inputSchema: {
    ...writeDraftTool.inputSchema,
    required: ["chapterId", "content"],
    properties: {
      ...(writeDraftTool.inputSchema.properties as Record<string, unknown>),
      chapterId: writingChapterId,
    },
  },
});

export const renameChapterTool = defineAiNovelTool({
  name: "rename_chapter",
  description: "Change only the title of the specified chapter in the current book.",
  visibility: { agentProtocol: "pi-v1", minAppVersion: "1.9.0" },
  writingPrompt: [
    {
      text: "For a title-only change, use rename_chapter with the requested title and target chapterId. If the target remains unclear, ask in chat.",
    },
    {
      text: "Use read_book_context when the author refers to a chapter by number.",
      requiresTools: ["read_book_context"],
    },
  ],
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["chapterId", "title"],
    properties: {
      title: { type: "string", minLength: 1 },
      chapterId: writingChapterId,
    },
  },
});

export const draftTools: AiNovelToolDefinition[] = [readDraftTool, writeDraftTool, editDraftTool, renameChapterTool, readDraftLineTool];

export const interactionTools: AiNovelToolDefinition[] = [
  defineAiNovelTool({
    name: "ask_question",
    description: "Ask one focused question when user clarification is required. Options must be a real JSON array of { label, subtitle } objects, never a JSON string. This is single-select; custom input is enabled by default, so pass allowCustom=false only when custom input must be disabled.",
    visibility: {},
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["question", "options"],
      properties: {
        question: {
          type: "string",
          description: "Complete focused question to ask the user.",
        },
        options: {
          type: "array",
          description: "Available choices as a real JSON array. Do not pass a JSON-encoded string.",
          minItems: 2,
          maxItems: 4,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["label", "subtitle"],
            properties: {
              label: {
                type: "string",
                description: "Concise option display text.",
              },
              subtitle: {
                type: "string",
                description: "Short user-facing explanation shown under this option.",
              },
            },
          },
        },
        allowCustom: {
          type: "boolean",
          description: "Allow typing a custom answer. Defaults to true when omitted.",
        },
      }
    }
  }),
];

export const readyCheckpointTool = defineAiNovelTool({
  name: "ready",
  description: "Pause at the ready checkpoint when the author-facing plan is reviewable and can be used to start writing.",
  visibility: {},
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["summary", "mainLine"],
    properties: {
      summary: {
        type: "string",
        description: "Concise user-facing ready-card summary.",
      },
      mainLine: {
        type: "object",
        description: "The confirmed 6-10 chapter MainLine plan that Writing Entry Preparation will use.",
        additionalProperties: true,
      },
    }
  }
});
