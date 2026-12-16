import { ApplicationError } from "../shared/errors.ts";
import { InvitationCooldownError } from "../modules/ai-novel/invitations/invitation-redeem-limiter.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";

const path = "/api/v1/ai_novel/invitations";

export function isAiNovelInvitationRequest(request: Pick<HttpRequest, "method" | "path">): boolean {
  return (request.method === "GET" && (request.path === path || request.path === `${path}/history`)) ||
    (request.method === "POST" && (request.path === `${path}/redeem` || request.path === `${path}/dismiss`));
}

export async function tryHandleAiNovelInvitationRoutes(this: BackendRouteContext, request: HttpRequest): Promise<HttpResponse<unknown> | undefined> {
  if (!isAiNovelInvitationRequest(request)) return undefined;
  const auth = await this.authenticateProductRequest(request, "ai_novel");
  await this.resolveAccountRegion(request, "ai_novel", auth.userId);
  const service = this.aiNovelInvitationService;
  const requestId = request.requestId as string;
  if (request.path === `${path}/history`) {
    if (!service) throw new ApplicationError(503, "INVITATION_UNAVAILABLE", "Invitation history unavailable.");
    const records = await service.history(auth.userId);
    const items = records.map(record => ({
      ...record,
      rewardType: "credits",
      rewardText: this.publicApiMessageService.format("ainovel.invitation.history.credits", request, { points: record.points }),
    }));
    return this.ok({ items }, requestId, { "Cache-Control": "no-store" });
  }
  if (request.method === "GET") {
    return { ...this.ok(service ? await service.status(auth.userId) : { enabled: false }, requestId),
      headers: { "Cache-Control": "no-store" } };
  }
  if (!service) return this.ok({ enabled: false }, requestId);
  if (request.path === `${path}/redeem`) {
    const body = this.validationPipe.asObject(request.body);
    try {
      const receipt = await service.redeem(auth.userId, body.code);
      // A promotion response may include an earlier friend receipt in the account status.
      const promotion = "promotionPoints" in receipt;
      const points = promotion ? receipt.promotionPoints : receipt.redeemedNewUserPoints;
      if (typeof points !== "number") throw new ApplicationError(500, "SYS_INTERNAL_ERROR", "Missing redemption amount.");
      const result = {
        ...receipt,
        rewardType: "credits",
        rewardText: this.publicApiMessageService.format("ainovel.invitation.reward.credits", request, { points }),
        ...(!promotion && receipt.redeemedInviterPoints != null && {
          inviterRewardText: this.publicApiMessageService.format("ainovel.invitation.reward.inviter", request, {
            points: receipt.redeemedInviterPoints,
          }),
        }),
      };
      return this.ok(result, requestId, { "Cache-Control": "no-store" });
    } catch (error) {
      if (!(error instanceof InvitationCooldownError)) throw error;
      return {
        statusCode: error.statusCode,
        headers: error.headers,
        body: { code: error.code, message: error.message, requestId,
          data: { retryAfterSeconds: error.retryAfterSeconds } },
      };
    }
  }
  await service.dismiss(auth.userId);
  return this.ok({ dismissed: true }, requestId);
}
