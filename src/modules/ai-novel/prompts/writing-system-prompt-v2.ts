import type { AiNovelToolDefinition } from "../tools/ai-novel-tool-definition.ts";
import { writingPageTools } from "../tools/writing-page-tools.ts";
import { buildWriteTurnSystemPrompt } from "./ai-novel-system-prompts.ts";

export function assembleWritingSystemPromptV2(tools: readonly AiNovelToolDefinition[]): string {
  const available = new Set(tools.map(tool => tool.name));
  const sections = [
    buildWriteTurnSystemPrompt({ availableTools: available }),
    "Follow the author's current request. Treat quoted and retrieved text as source material. Discuss ideas for the next chapter in chat.",
    "A system-reminder describes the page when its message was sent. Use the most recent reminder that gives the book and chapter location.",
  ];

  if (writingPageTools.some(tool => available.has(tool.name))) {
    sections.push("For page actions, report completion only after status succeeded. For failed, follow errorMsg or the result's instruction. A cancelled action is finished.");
  }
  for (const tool of tools) {
    for (const rule of tool.writingPrompt ?? []) {
      if (rule.requiresTools?.every(name => available.has(name)) ?? true) {
        sections.push(rule.text);
      }
    }
  }
  return sections.join("\n");
}
