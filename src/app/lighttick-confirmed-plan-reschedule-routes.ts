import { ConfirmedPlanReschedule } from "../modules/lighttick/planning/confirmed-plan-reschedule.ts";
import type { LightTickRuntime } from "../modules/lighttick/lighttick-runtime.ts";
import type { LightTickOwner } from "../modules/lighttick/lighttick.types.ts";
import { ApplicationError } from "../shared/errors.ts";
import type { HttpRequest } from "../shared/types.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";
import { bodyOf, idempotent, response } from "./lighttick-v1-http.ts";

export async function handleConfirmedPlanReschedule(context: BackendRouteContext, runtime: LightTickRuntime,
  owner: LightTickOwner, request: HttpRequest, assertActive: () => Promise<void>) {
  const match = /^\/api\/v1\/lighttick\/plans\/([\w-]{1,128})\/reschedule(?:\/(preview|confirm))?$/.exec(request.path);
  if (!match) return;
  const [, id, action] = match;
  const method = action ? "POST" : "GET";
  if (request.method !== method)
    throw new ApplicationError(405, "REQ_METHOD_NOT_ALLOWED", "Method is not supported.", undefined, { Allow: method });
  const service = new ConfirmedPlanReschedule(runtime.repository, () => runtime.today.now());
  let data: unknown;
  if (action === "confirm") {
    data = await idempotent(runtime, owner, request, "plan", id!, "reschedule-confirmed-selection", async () => {
      await assertActive();
      return service.confirm(owner, id!, bodyOf(request));
    });
  } else {
    data = action === "preview" ? await service.preview(owner, id!, bodyOf(request)) : await service.read(owner, id!);
  }
  const result = response(context, request, data);
  result.headers = { ...result.headers, "Cache-Control": "no-store" };
  return result;
}
