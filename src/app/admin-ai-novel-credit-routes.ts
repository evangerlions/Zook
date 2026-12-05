import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";

const root = "/api/v1/admin/apps/ai_novel/credit-grants";
function creditGrantAction(request: Pick<HttpRequest, "method" | "path">) {
  if (request.method === "GET" && request.path === `${root}/users`) return "search";
  if (request.method === "GET" && request.path === root) return "records";
  if (request.method === "POST" && request.path === root) return "grant";
}

export function isAdminAiNovelCreditRequest(request: Pick<HttpRequest, "method" | "path">): boolean {
  return creditGrantAction(request) !== undefined;
}

export async function tryHandleAdminAiNovelCreditRoutes(this: BackendRouteContext, request: HttpRequest): Promise<HttpResponse<unknown> | undefined> {
  const action = creditGrantAction(request);
  if (!action) return undefined;
  const session = this.requireAdminSession(request);
  const data = action === "search" ? await this.aiNovelCreditAdminService.search(request.query?.field, request.query?.query)
    : action === "records" ? await this.aiNovelCreditAdminService.records(request.query?.offset)
    : await this.aiNovelCreditAdminService.grant(this.validationPipe.asObject(request.body), session.username);
  return this.ok(data, request.requestId as string, { "Cache-Control": "no-store" });
}
