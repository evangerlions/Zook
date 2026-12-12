import type { LightTickRepository } from "../modules/lighttick/lighttick.repository.ts";
import type { LightTickOwner } from "../modules/lighttick/lighttick.types.ts";
import { HouseholdFinanceService } from "../modules/lighttick/household-finance/household-finance.service.ts";
import { ApplicationError } from "../shared/errors.ts";
import type { HttpRequest } from "../shared/types.ts";
import { bodyOf, idempotencyKeyOf } from "./lighttick-v1-http.ts";

export const householdFinancePath = "/api/v1/lighttick/household-finance";

export function handleHouseholdFinanceRequest(
  repository: LightTickRepository, owner: LightTickOwner, request: HttpRequest, authorize: () => Promise<void>,
) {
  const { path, method } = request;
  if (![householdFinancePath, householdFinancePath + "/commands", householdFinancePath + "/export"].includes(path))
    return undefined;
  const service = new HouseholdFinanceService(repository, authorize);
  if (method === "GET" && path === householdFinancePath)
    return service.read(owner, request.query?.date, request.query?.month, request.query?.flows_confirmed);
  if (method === "GET" && path.endsWith("/export")) return service.export(owner);
  if (method === "POST" && path.endsWith("/commands"))
    return service.command(owner, bodyOf(request), idempotencyKeyOf(request));
  throw new ApplicationError(405, "VALIDATION_ERROR", "不支持此家庭理财操作。");
}
