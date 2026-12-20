export interface OpsSqlHealth {
  status: "ok" | "unavailable";
  pool: { total: number; idle: number; waiting: number; checkoutMs: number };
  blockers: {
    oldestIdleTransactionMs: number;
    blockedSessions: number;
    requestLockWaiters: number;
    requestLockOldestIdleMs: number;
  } | null;
}

export interface OpsFeedbackItem {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: "new" | "doing" | "done";
  needsReply: boolean;
  lastUserMessageAt: string;
  lastSupportMessageAt: string | null;
}

export interface OpsFeedbackSummary {
  items: OpsFeedbackItem[];
  nextCursor: string | null;
  pendingReplies: number;
  oldestPendingAt: string | null;
}

export interface OpsLlmSummary {
  windowMinutes: number;
  business: OpsLlmCounts;
  moderation: OpsLlmCounts;
}

export interface OpsLlmCounts {
  success: number;
  failure: number;
  timeout: number;
  cancelled: number;
  p95Ms: number | null;
}

export interface OpsHealthStore {
  sql(): Promise<OpsSqlHealth>;
  feedback(cursor?: string): Promise<OpsFeedbackSummary>;
  llm(): Promise<OpsLlmSummary>;
}
