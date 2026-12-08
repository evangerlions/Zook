export interface LlmToolExecution {
  eventId: string;
  toolName: string;
  skillName?: string;
}

export interface LlmToolUsageGroup {
  sceneKey: string;
  toolName: string;
  skillName: string | null;
  count: number;
}

export interface LlmToolUsageStore {
  record(appId: string, sceneKey: string, events: LlmToolExecution[]): Promise<void>;
  group(appId: string, from: Date, to: Date): Promise<LlmToolUsageGroup[]>;
}
