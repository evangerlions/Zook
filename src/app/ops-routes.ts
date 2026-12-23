import type { OpsRole } from "../modules/ops/ops-sessions.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";
import { ApplicationError, badRequest } from "../shared/errors.ts";
import { getHeader } from "../shared/utils.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";

const root = "/api/v1/ops";
export const isOpsPath = (path: string) => path.startsWith(`${root}/`);
const monitorReads = new Set([`${root}/sql`, `${root}/feedback`, `${root}/llm`, "/api/v1/admin/metrics/overview"]);

const feedbackRoot = "/api/v1/admin/apps/ai_novel/feedback";

function allowsFeedback(method: string, path: string): boolean {
  if (path === feedbackRoot) return method === "GET";
  if (!path.startsWith(feedbackRoot + "/")) return false;
  const resource = path.slice(feedbackRoot.length + 1);
  switch (method) {
    case "GET": return /^[A-Za-z0-9_-]{1,100}(?:\/attachments\/[A-Za-z0-9_-]{1,100})?$/.test(resource);
    case "POST": return /^[A-Za-z0-9_-]{1,100}\/messages$/.test(resource);
    case "PATCH": return /^[A-Za-z0-9_-]{1,100}\/status$/.test(resource);
    default: return false;
  }
}

export function enforceOpsScope(role: OpsRole, request: Pick<HttpRequest, "method" | "path">) {
  const { method, path } = request;
  if (role === "operator" && (isOpsPath(path) || path.startsWith("/api/v1/admin/"))
    && !(method === "POST" && path === `${root}/sessions`)) return;
  if (role === "feedback" && allowsFeedback(method, path)) return;
  if ((role === "monitor" || role === "feedback") && ((method === "GET" && monitorReads.has(path))
    || (method === "DELETE" && path === `${root}/sessions/current`))) return;
  throw new ApplicationError(403, "APP_SCOPE_FORBIDDEN", "Operations session cannot access this route.");
}

export async function tryHandleOpsRoutes(context: BackendRouteContext, request: HttpRequest): Promise<HttpResponse<unknown> | undefined> {
  const { method, path } = request;
  if (!isOpsPath(path)) return undefined;
  const requestId = request.requestId!;
  const reply = (data: unknown) => context.ok(data, requestId, { "Cache-Control": "no-store" });
  if (method === "POST" && path === `${root}/sessions/refresh`) {
    const { refreshToken } = request.body as { refreshToken?: unknown } ?? {};
    if (typeof refreshToken !== "string") badRequest("REQ_INVALID_BODY", "Refresh token required.");
    return reply(await context.opsSessions.refresh(refreshToken));
  }
  const session = context.requireAdminSession(request);
  if (method === "POST" && path === `${root}/sessions`) {
    const { role } = request.body as { role?: unknown } ?? {};
    if (role !== "operator" && role !== "monitor" && role !== "feedback") badRequest("REQ_INVALID_BODY", "Operations role required.");
    await context.recordRouteAudit({ appId: "common", action: "admin.ops_session.issue", actorUserId: session.username,
      resourceType: "ops_session", resourceId: role, payload: { requestId } });
    return reply(await context.opsSessions.issue(session.username, role));
  }
  const revocation = /^\/api\/v1\/ops\/sessions\/(current|[\da-f-]{36})$/.exec(path);
  if (method === "DELETE" && revocation) {
    const id = revocation[1] === "current" ? session.id : revocation[1]!;
    await context.opsSessions.revoke(id, session.username);
    return reply({ revoked: true });
  }
  if (method === "GET" && monitorReads.has(path)) {
    const health = context.getOpsHealthStore();
    if (!health) throw new ApplicationError(503, "SYS_DATABASE_UNAVAILABLE", "Operations data unavailable.");
    if (path.endsWith("/feedback")) return reply(await health.feedback(request.query?.cursor));
    if (path.endsWith("/llm")) return reply({ ...await health.llm(), compaction: await context.compactionSummary() });
    const data = await health.sql(), response = reply(data);
    return data.status === "ok" ? response : { ...response, statusCode: 503 };
  }
  throw new ApplicationError(404, "REQ_ROUTE_NOT_FOUND", "Operations route not found.");
}

export function opsBearer(request: Pick<HttpRequest, "headers">): string | undefined {
  const header = getHeader(request.headers, "authorization");
  return /^Bearer\s+(zo[ar]_\S+)$/i.exec(header ?? "")?.[1];
}
