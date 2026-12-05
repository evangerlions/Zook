import type { BackendRouteContext } from "./backend-route-context.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import type { LightTickRuntime } from "../modules/lighttick/lighttick-runtime.ts";
import { LightTickCaseCatalog } from "../modules/lighttick/cases/case-catalog.ts";
import { buildLightTickPublicConfiguration } from "../modules/lighttick/lighttick-public-config.ts";
import { ApplicationError } from "../shared/errors.ts";
import { getHeader } from "../shared/utils.ts";

const prefix = "/api/v1/lighttick/cases";
const adminPrefix = "/api/v1/admin/apps/lighttick/cases";
const noStore = { "Cache-Control": "no-store" };
const missing = () => new ApplicationError(404, "LIGHTTICK_RESOURCE_NOT_FOUND", "This case is unavailable.");
const invalid = () => new ApplicationError(400, "REQ_FIELD_INVALID", "Review the case request.");

function bodyOf(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

export async function tryHandleLightTickCaseRoutes(context: BackendRouteContext, enabled: boolean,
  runtime: LightTickRuntime | undefined, request: HttpRequest): Promise<HttpResponse<unknown> | undefined> {
  if (request.path !== prefix && !request.path.startsWith(prefix + "/")) return undefined;
  const actor = await context.authenticateProductRequest(request, "lighttick");
  if (!enabled || !runtime) throw missing();
  const owner = { appId: "lighttick" as const, userId: actor.userId };
  const authorize = async () => {
    await context.authenticateProductRequest(request, "lighttick");
    if (await runtime.guestIdentity?.getActive(actor.userId))
      throw new ApplicationError(403, "APP_SCOPE_FORBIDDEN", "A registered account is required.");
    await runtime.scopePolicy.assertFull();
    if (!buildLightTickPublicConfiguration(enabled, await runtime.scopePolicy.record()).features.case_catalog) throw missing();
  };
  await authorize();
  const catalog = new LightTickCaseCatalog(runtime.repository, () => runtime.today.now());
  const [id = "", sub = "", extra] = request.path.slice(prefix.length).split("/").slice(1);
  if (extra !== undefined || id && !/^[\w-]{1,128}$/.test(id) || sub && !/^[\w-]{1,128}$/.test(sub)) throw missing();
  const after = request.query?.after ?? "";
  let data: unknown;
  if (request.method === "GET") {
    if (!id) {
      const kind = request.query?.kind;
      if (kind !== undefined && kind !== "plan" && kind !== "course") throw invalid();
      data = await catalog.list(kind, request.query?.q ?? "", after);
    } else if (id === "mine") {
      data = sub ? await catalog.privateDetail(owner, sub) : await catalog.own(owner, after);
    } else if (id === "enrollments") {
      data = sub ? await catalog.enrollment(owner, sub) : await catalog.listEnrollments(owner, after);
    } else if (sub === "preview") {
      data = await catalog.preview(owner, id);
    } else if (!sub) data = await catalog.detail(id);
    else throw missing();
  } else {
    const action = request.method === "PATCH" && id === "enrollments" && sub ? "progress" :
      request.method === "PATCH" && id && !sub ? "edit" :
      request.method === "POST" && !id ? "create" :
      request.method === "POST" && id && ["submit", "withdraw", "adopt"].includes(sub) ? sub : "";
    if (!action) throw missing();
    const eligible = async () => {
      const config = await runtime.scopePolicy.record();
      const pilot = config && JSON.parse(config.configValue).settings?.casePilotAuthors;
      return Array.isArray(pilot) && pilot.includes(owner.userId);
    };
    data = await catalog.command(owner, getHeader(request.headers, "idempotency-key") ?? "", action,
      action === "progress" ? sub : id, bodyOf(request.body), eligible, authorize);
  }
  return context.ok(data, request.requestId ?? "", noStore);
}

export async function tryHandleLightTickCaseModeration(context: BackendRouteContext, enabled: boolean,
  runtime: LightTickRuntime | undefined, request: HttpRequest): Promise<HttpResponse<unknown> | undefined> {
  if (request.path !== adminPrefix && !request.path.startsWith(adminPrefix + "/")) return undefined;
  const actor = context.requireAdminSession(request);
  await context.assertAdminSensitiveOperation(actor, "lighttick.cases.moderate");
  if (!enabled || !runtime) throw missing();
  const catalog = new LightTickCaseCatalog(runtime.repository);
  const requestId = request.requestId ?? "";
  if (request.method === "GET" && request.path === adminPrefix) {
    const state = request.query?.state ?? "pending";
    if (state !== "pending" && state !== "published") throw invalid();
    await context.recordRouteAudit({ appId: "lighttick", actorUserId: actor.adminUser,
      action: "lighttick.cases.moderation.read", resourceType: "shared_case", resourceId: state, payload: { requestId } });
    return context.ok(await catalog.moderationQueue(state, request.query?.after ?? ""), requestId, noStore);
  }
  const id = request.path.slice(adminPrefix.length + 1);
  if (request.method !== "POST" || !/^case_[\w-]+$/.test(id)) throw missing();
  const { action, version, reason } = bodyOf(request.body);
  if ((action !== "approve" && action !== "reject" && action !== "withdraw") ||
      !Number.isInteger(version) || typeof reason !== "string" ||
      action !== "approve" && !reason.trim()) throw invalid();
  const result = await catalog.moderate(id, Number(version), action, reason);
  await context.recordAdminMutationAudit({ appId: "lighttick", actorUserId: actor.adminUser,
    action: "lighttick.cases." + action, resourceType: "shared_case", resourceId: id, payload: { version, requestId } });
  return context.ok(result, requestId, noStore);
}
