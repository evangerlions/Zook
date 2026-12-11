import type { LlmRouteRef } from "./llm-health.service.ts";

export interface CircuitFailure {
  userHash: string;
  occurredAt: string;
}

export type CircuitOpenReason =
  | "confirmation_probes_failed"
  | "insufficient_balance"
  | "balance_sweep_probe_failed";

export interface CircuitState {
  ref: Required<LlmRouteRef>;
  state: "closed" | "confirming" | "open";
  failures: CircuitFailure[];
  confirmationStartedAt?: string;
  confirmationLeaseId?: string;
  confirmationLeaseUntil?: string;
  openedAt?: string;
  openReason?: CircuitOpenReason;
  blockedUntil?: string;
  nextRecoveryAt?: string;
  recoverySuccessCount: number;
  recoveryFailureCount: number;
  probeLeaseId?: string;
  probeLeaseUntil?: string;
}
