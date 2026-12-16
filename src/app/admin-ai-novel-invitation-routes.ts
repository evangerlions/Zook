import type { BackendRouteContext } from "./backend-route-context.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import { ApplicationError } from "../shared/errors.ts";
import { promotionInput } from "../modules/ai-novel/invitations/invitation-admin.ts";
import { billingEnvironment } from "../modules/billing/billing-environment.ts";

const root = "/api/v1/admin/apps/ai_novel/invitations";
export function isAdminInvitationRequest(request: Pick<HttpRequest, "method" | "path">) {
  return (
    (request.method === "GET" && request.path === root) ||
    (request.method === "POST" && [root + "/promotions", root + "/promotions/revoke"].includes(request.path))
  );
}

export async function tryHandleAdminInvitationRoutes(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown> | undefined> {
  if (!isAdminInvitationRequest(request)) return undefined;
  const { username } = this.requireAdminSession(request);
  const store = this.getInvitationStore();
  if (!store) throw new ApplicationError(503, "INVITATION_UNAVAILABLE", "Invitation storage unavailable.");
  const environment = billingEnvironment();
  const headers = { "Cache-Control": "no-store" };
  const requestId = request.requestId as string;
  if (request.method === "GET") {
    const { type = "friend", search = "", availableOnly = "false" } = request.query ?? {};
    const offset = Number(request.query?.offset ?? 0);
    if ((type !== "friend" && type !== "promotion") || !Number.isSafeInteger(offset) || offset < 0)
      throw new ApplicationError(400, "REQ_INVALID_BODY", "Invalid report parameters.");
    if (availableOnly !== "false" && !(type === "promotion" && availableOnly === "true"))
      throw new ApplicationError(400, "REQ_INVALID_BODY", "Invalid promotion filter.");
    const report = await store.report(environment, {
      type,
      search: search.trim(),
      offset,
      availableOnly: availableOnly === "true",
    });
    await this.recordAdminReadAudit(
      username,
      "admin.invitations.read",
      "invitation",
      "ai_novel",
      requestId,
      "metadata_only",
    );
    return this.ok(report, requestId, headers);
  }
  const body = this.validationPipe.asObject(request.body);
  const revoke = request.path.endsWith("/revoke");
  const code = revoke ? body.code : await store.createPromotion(environment, promotionInput(body), username);
  if (typeof code !== "string" || !/^[A-Z0-9]{6}$/.test(code))
    throw new ApplicationError(400, "REQ_INVALID_BODY", "Invalid promotion code.");
  if (revoke) await store.revokePromotion(environment, code, username);
  await this.recordAdminMutationAudit({
    appId: "ai_novel",
    action: revoke ? "admin.promotion.revoke" : "admin.promotion.create",
    resourceType: "promotion",
    resourceId: code,
    payload: { adminUser: username, environment, requestId },
  });
  return this.ok({ code }, requestId, headers);
}
