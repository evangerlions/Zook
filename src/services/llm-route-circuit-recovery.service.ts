import { prepareLlmUpstreamHeaders } from "./llm-upstream-headers.ts";
import type { CommonLlmConfigService } from "./common-llm-config.service.ts";
import type { LLMProvider } from "./llm-manager.ts";
import type { StructuredLogger } from "../infrastructure/logging/pino-logger.module.ts";
import { llmErrorDiagnosticCode } from "./llm-error-diagnostic-code.ts";
import { isLlmBalanceFailure, type LlmBalanceSweepTrigger } from "./llm-balance-failure.ts";
import { buildLlmSmokeChatRequest } from "./llm-smoke-chat-request.ts";
import type {
  LlmRouteCircuitBreakerService,
  LlmRouteCircuitConfirmation,
} from "./llm-route-circuit-breaker.service.ts";
import type { LlmRouteRef } from "./llm-health.service.ts";

/** Runs immediate confirmation and worker recovery probes; it never retries a user request. */
export class LlmRouteCircuitRecoveryService {
  constructor(
    private readonly commonLlmConfigService: CommonLlmConfigService,
    private readonly circuitBreaker: LlmRouteCircuitBreakerService,
    private readonly chatProviders: Record<string, LLMProvider>,
    private readonly logger?: StructuredLogger,
  ) {}

  async sweepProviderBalance({ route: trigger, revision: triggerRevision, providerConfig }: LlmBalanceSweepTrigger): Promise<void> {
    if (trigger.operation !== undefined && trigger.operation !== "chat") return;
    const snapshot = await this.commonLlmConfigService.getRuntimeConfigSnapshot();
    if (!snapshot || snapshot.revision !== triggerRevision) return;
    const { config, revision } = snapshot;
    const provider = config?.providers.find((item) => item.key === trigger.provider && item.enabled);
    if (!config?.enabled || !config.routeCircuitBreaker?.enabled || !provider
      || provider.apiKey !== providerConfig.apiKey || provider.baseUrl !== providerConfig.baseUrl
      || !this.chatProviders[provider.type ?? provider.key]) return;
    const deadline = await this.circuitBreaker.claimBalanceSweep(provider.key);
    if (deadline === undefined) return;
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return;
    const signal = AbortSignal.timeout(remainingMs);
    const canContinue = async () => {
      const latest = await this.commonLlmConfigService.getRuntimeConfigSnapshot();
      const current = latest?.config.providers.find((item) => item.key === provider.key);
      return !signal.aborted && latest?.revision === revision && current?.enabled
        && current.apiKey === provider.apiKey && current.baseUrl === provider.baseUrl;
    };
    this.logger?.info("LLM provider balance sweep started", { provider: provider.key });
    for (const model of config.models) {
      if (model.kind !== "chat") continue;
      for (const route of model.routes) {
        if (signal.aborted) return;
        if (!route.enabled || route.provider !== provider.key) continue;
        if (model.key === trigger.modelKey && route.providerModel === trigger.providerModel) continue;
        const ref = { modelKey: model.key, provider: provider.key, providerModel: route.providerModel, operation: "chat" as const };
        if (await this.circuitBreaker.isOpen(ref, true)) continue;
        if (!(await canContinue())) return;
        const result = await this.probe(config, ref, signal);
        if (!(await canContinue())) return;
        if (result !== "success") {
          await this.circuitBreaker.openForBalanceFailure(
            ref, result === "insufficient_balance" ? result : "balance_sweep_probe_failed",
          );
        }
      }
    }
    this.logger?.info("LLM provider balance sweep completed", { provider: provider.key });
  }

  async runDueRecoveries(): Promise<{ attempted: number; restored: number; failed: number }> {
    const config = await this.commonLlmConfigService.getRuntimeConfig();
    return this.circuitBreaker.recoverDueRoutes(
      Boolean(config?.enabled && config.routeCircuitBreaker?.enabled),
      async (ref) => (await this.probe(config, ref)) === "success",
    );
  }

  async confirmRoute(ref: LlmRouteRef): Promise<void> {
    const config = await this.commonLlmConfigService.getRuntimeConfig();
    if (!config?.enabled || !config.routeCircuitBreaker?.enabled) {
      this.logger?.warn("LLM route circuit confirmation skipped", {
        ...ref,
        reason: "llm_or_circuit_breaker_disabled",
      });
      return;
    }
    const confirmation = await this.circuitBreaker.claimCircuitConfirmation(ref);
    if (!confirmation) return;
    await this.runConfirmation(config, confirmation);
  }

  async runPendingConfirmations(): Promise<{ attempted: number; cleared: number; opened: number }> {
    const config = await this.commonLlmConfigService.getRuntimeConfig();
    if (!config?.enabled || !config.routeCircuitBreaker?.enabled) {
      return { attempted: 0, cleared: 0, opened: 0 };
    }
    let attempted = 0;
    let cleared = 0;
    let opened = 0;
    while (true) {
      const confirmation = await this.circuitBreaker.claimNextCircuitConfirmation();
      if (!confirmation) break;
      attempted += 1;
      const result = await this.runConfirmation(config, confirmation);
      if (result === "cleared") cleared += 1;
      if (result === "opened") opened += 1;
    }
    return { attempted, cleared, opened };
  }

  private async runConfirmation(
    config: Awaited<ReturnType<CommonLlmConfigService["getRuntimeConfig"]>>,
    confirmation: LlmRouteCircuitConfirmation,
  ): Promise<"cleared" | "opened" | "skipped"> {
    const first = await this.probe(config, confirmation.ref);
    // Retry only an ordinary failure. A structured balance error is conclusive.
    const result = first === "failure" ? await this.probe(config, confirmation.ref) : first;
    return this.circuitBreaker.completeCircuitConfirmation(
      confirmation, result === "success",
      result === "insufficient_balance" ? result : "confirmation_probes_failed",
    );
  }

  private async probe(
    config: Awaited<ReturnType<CommonLlmConfigService["getRuntimeConfig"]>>,
    ref: Required<LlmRouteRef>,
    signal?: AbortSignal,
  ): Promise<"success" | "failure" | "insufficient_balance"> {
    const model = config?.models.find((item) => item.key === ref.modelKey && item.kind === "chat");
    if (!model) {
      this.logProbeFailure(ref, "model_not_found_or_not_chat");
      return "failure";
    }
    const route = model?.routes.find((item) =>
      item.provider === ref.provider && item.providerModel === ref.providerModel && item.enabled,
    );
    if (!route) {
      this.logProbeFailure(ref, "enabled_route_not_found");
      return "failure";
    }
    const provider = config?.providers.find((item) => item.key === ref.provider && item.enabled);
    if (!provider) {
      this.logProbeFailure(ref, "provider_disabled_or_not_found");
      return "failure";
    }
    const adapter = this.chatProviders[provider.type ?? ref.provider];
    if (!adapter) {
      this.logProbeFailure(ref, "provider_adapter_not_registered");
      return "failure";
    }
    try {
      const request = buildLlmSmokeChatRequest({ model, route, provider }, "representative");
      const upstreamHeaders = await prepareLlmUpstreamHeaders({
        provider: provider.key,
        providerModel: route.providerModel,
        config: config?.upstreamHeaders,
        kind: "route_probe",
      });
      const response = await adapter.complete({ ...request, model: { ...request.model, upstreamHeaders }, signal });
      const succeeded = Boolean(response.text.trim() || response.reasoningText?.trim() || response.toolCalls?.length);
      if (!succeeded) this.logProbeFailure(ref, "probe_returned_empty_response");
      return succeeded ? "success" : "failure";
    } catch (error) {
      const balanceFailure = isLlmBalanceFailure(ref.provider, error, provider.type);
      this.logProbeFailure(ref, balanceFailure ? "probe_insufficient_balance" : "probe_request_failed", llmErrorDiagnosticCode(error));
      return balanceFailure ? "insufficient_balance" : "failure";
    }
  }

  private logProbeFailure(ref: Required<LlmRouteRef>, reason: string, errorCode?: string): void {
    this.logger?.warn("LLM route circuit probe failed", {
      ...ref,
      reason,
      errorCode,
    });
  }
}
