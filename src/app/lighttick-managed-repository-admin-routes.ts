import type { BackendRouteContext } from "./backend-route-context.ts";
import type { LightTickRuntime } from "../modules/lighttick/lighttick-runtime.ts";
import type { HttpRequest } from "../shared/types.ts";
import { getHeader } from "../shared/utils.ts";
import { fail, object } from "../modules/lighttick/learning/native-learning.validation.ts";

export async function handleManagedRepositoryAdmin(
  context: BackendRouteContext, runtime: LightTickRuntime | undefined, request: HttpRequest,
) {
  if (request.path !== "/api/v1/admin/apps/lighttick/managed-repository") return;
  const session = context.requireAdminSession(request);
  const settings = runtime?.managedRepository;
  if (!settings) fail(503, "LightTick 平台仓库暂不可用。");
  const headers = { "Cache-Control": "no-store" };
  if (request.method === "GET") {
    await context.recordAdminReadAudit(session.adminUser, "lighttick.managed_repository.read",
      "managed_repository", "default", request.requestId, "metadata_only");
    return context.ok(await settings.summary(), request.requestId ?? "", headers);
  }
  if (request.method === "PUT") {
    const authorize = () => context.assertAdminSensitiveOperation(session, "lighttick.managed_repository.write");
    await authorize();
    const result = await settings.update(object(request.body), getHeader(request.headers, "idempotency-key") ?? "", authorize);
    await context.recordAdminMutationAudit({
      appId: "lighttick", actorUserId: session.adminUser, action: "lighttick.managed_repository.update",
      resourceType: "managed_repository", resourceId: "default",
      payload: { provider: result.provider, revision: result.revision, configured: result.configured, requestId: request.requestId },
    });
    return context.ok(result, request.requestId ?? "", headers);
  }
  fail(404, "平台仓库接口不存在。");
}
