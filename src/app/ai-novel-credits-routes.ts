import type { BackendRouteContext } from "./backend-route-context.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import { creditMicrosInteger } from "../modules/ai-novel/credits/ai-novel-credits-dto.ts";

export function isAiNovelCreditBalanceRequest(request: Pick<HttpRequest, "method" | "path">): boolean {
  return request.method === "GET" && request.path === "/api/v1/ai_novel/credits";
}

export async function tryHandleAiNovelCreditsRoutes(this: BackendRouteContext, request: HttpRequest): Promise<HttpResponse<unknown> | undefined> {
  if (!isAiNovelCreditBalanceRequest(request)) return undefined;
  const auth = await this.authenticateProductRequest(request, "ai_novel");
  const raw = await this.aiNovelLlmService.creditsFlow.credits.balanceMicros(auth.userId);
  return this.ok({
    tier: raw.tier, refreshAt: raw.refreshAt,
    periodicMicros: creditMicrosInteger(raw.periodicMicros),
    periodicLimitMicros: creditMicrosInteger(raw.periodicLimitMicros),
    giftMicros: creditMicrosInteger(raw.giftMicros),
    remainingMicros: creditMicrosInteger(raw.remainingMicros),
  }, request.requestId as string);
}
