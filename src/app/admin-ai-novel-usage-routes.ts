import { parseStorage } from "../modules/ai-novel/storage/report.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";

export function isAdminAiNovelUsageRequest(
  request: Pick<HttpRequest, "method" | "path">,
): boolean {
  return (
    request.method === "GET" &&
    (request.path === "/api/v1/admin/apps/ai_novel/usage" ||
      request.path === "/api/v1/admin/apps/ai_novel/cloud-sync/storage")
  );
}

export async function tryHandleAdminAiNovelUsageRoutes(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown> | undefined> {
  if (!isAdminAiNovelUsageRequest(request)) return undefined;
  const session = this.requireAdminSession(request);
  if (request.path.endsWith("/storage")) {
    const query = parseStorage(request.query ?? {});
    const data = await this.syncStorage(query);
    await this.recordRouteAudit({
      appId: "ai_novel",
      actorUserId: session.username,
      action: "admin.ai_novel.storage.read",
      resourceType: "sync_storage",
      resourceId: query.region,
      payload: {
        requestId: request.requestId,
        group: query.group,
        uid: query.uid,
      },
    });
    return this.ok(data, request.requestId as string, {
      "Cache-Control": "no-store",
    });
  }
  const result = await this.aiNovelUsageAdminService.report(
    request.query ?? {},
  );
  await this.recordAdminBillingReadAudit({
    adminUser: session.username,
    appId: "ai_novel",
    action: "admin.ai_novel.usage.read",
    resourceId: "usage",
    requestId: request.requestId,
    filterNames: Object.keys(request.query ?? {}).sort(),
  });
  return this.ok(result, request.requestId as string, {
    "Cache-Control": "no-store",
  });
}
