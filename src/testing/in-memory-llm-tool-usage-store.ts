import type { LlmToolExecution, LlmToolUsageGroup, LlmToolUsageStore } from "../infrastructure/database/llm-tool-usage-store.ts";

export class InMemoryLlmToolUsageStore implements LlmToolUsageStore {
  private readonly eventsByApp = new Map<string, Map<string, LlmToolUsageGroup & { recordedAt: Date }>>();

  async record(appId: string, sceneKey: string, events: LlmToolExecution[]): Promise<void> {
    const appEvents = this.eventsByApp.get(appId) ?? new Map();
    this.eventsByApp.set(appId, appEvents);
    const recordedAt = new Date();
    for (const { eventId, toolName, skillName } of events) {
      if (!appEvents.has(eventId)) {
        appEvents.set(eventId, { sceneKey, toolName, skillName: skillName ?? null, count: 1, recordedAt });
      }
    }
  }

  async group(appId: string, from: Date, to: Date): Promise<LlmToolUsageGroup[]> {
    const groups = new Map<string, LlmToolUsageGroup>();
    for (const { recordedAt, sceneKey, toolName, skillName } of this.eventsByApp.get(appId)?.values() ?? []) {
      if (recordedAt < from || recordedAt >= to) continue;
      const key = JSON.stringify([sceneKey, toolName, skillName]);
      const group = groups.get(key) ?? { sceneKey, toolName, skillName, count: 0 };
      group.count++;
      groups.set(key, group);
    }
    return [...groups.values()];
  }
}
