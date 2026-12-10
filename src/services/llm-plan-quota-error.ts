const quotaCodes = new Map([
  ["bailian_token_plan", "insufficient_quota"],
  ["volcengine_agent_plan", "QuotaExceeded.AgentPlanQuotaExceeded"],
]);

/** Keep the same exact plan-quota match in circuit handling and log redaction. */
export function isLlmPlanQuotaError(adapter: string, status: unknown, code: unknown): boolean {
  return status === 429 && typeof code === "string" && quotaCodes.get(adapter) === code;
}
