import type { QueryResult, QueryResultRow } from "pg";

import type { LlmToolExecution, LlmToolUsageGroup, LlmToolUsageStore } from "../llm-tool-usage-store.ts";

type PostgresQuery = (sql: string, values: unknown[]) => Promise<QueryResult<QueryResultRow>>;

export class PostgresLlmToolUsageStore implements LlmToolUsageStore {
  constructor(private readonly query: PostgresQuery) {}

  async record(appId: string, sceneKey: string, events: LlmToolExecution[]): Promise<void> {
    await this.query(
      `INSERT INTO zook_llm_tool_usage (app_id, event_id, scene_key, tool_name, skill_name)
       SELECT $1, event."eventId", $2, event."toolName", event."skillName"
       FROM jsonb_to_recordset($3::jsonb) AS event("eventId" text, "toolName" text, "skillName" text)
       ON CONFLICT (app_id, event_id) DO NOTHING`,
      [appId, sceneKey, JSON.stringify(events)],
    );
  }

  async group(appId: string, from: Date, to: Date): Promise<LlmToolUsageGroup[]> {
    const { rows } = await this.query(
      `SELECT scene_key AS "sceneKey", tool_name AS "toolName",
              skill_name AS "skillName", count(*) AS count
       FROM zook_llm_tool_usage
       WHERE app_id = $1 AND recorded_at >= $2 AND recorded_at < $3
       GROUP BY scene_key, tool_name, skill_name`,
      [appId, from, to],
    );
    return rows.map((row) => ({
      sceneKey: row.sceneKey,
      toolName: row.toolName,
      skillName: row.skillName,
      count: Number(row.count),
    }));
  }
}
