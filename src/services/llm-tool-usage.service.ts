import type { LlmToolUsageStore } from "../infrastructure/database/llm-tool-usage-store.ts";
import type { LlmMetricsRange } from "../shared/types.ts";
import { buildMetricsWindow } from "./llm-metrics.service.ts";

export async function getLlmToolUsage(
  store: LlmToolUsageStore,
  filters: { appId: string; range: LlmMetricsRange; scene?: string },
  now = new Date(),
) {
  const { from, to } = buildMetricsWindow(filters.range, now);
  const groups = await store.group(filters.appId, from, to);
  const scenes = [...new Set(groups.map(({ sceneKey }) => sceneKey))].sort();
  const tools = new Map<string, number>();
  const skills = new Map<string, number>();
  let totalToolExecutions = 0;
  let totalSkillLoads = 0;
  for (const { sceneKey, toolName, skillName, count } of groups) {
    if (filters.scene && sceneKey !== filters.scene) continue;
    tools.set(toolName, (tools.get(toolName) ?? 0) + count);
    totalToolExecutions += count;
    if (skillName !== null) {
      skills.set(skillName, (skills.get(skillName) ?? 0) + count);
      totalSkillLoads += count;
    }
  }
  return {
    ...filters,
    from: from.toISOString(),
    to: to.toISOString(),
    scenes,
    totalToolExecutions,
    totalSkillLoads,
    distinctTools: tools.size,
    distinctSkills: skills.size,
    tools: byCount(tools),
    skills: byCount(skills),
  };
}

function byCount(totals: Map<string, number>) {
  return [...totals]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
