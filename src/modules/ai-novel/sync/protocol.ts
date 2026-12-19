import { ApplicationError } from "../../../shared/errors.ts";

export type Data = Record<string, unknown>;
export const agreement = "cloud-v1";
export function invalid(): never {
  throw new ApplicationError(400, "REQ_INVALID_BODY", "Invalid cloud sync request");
}
export function record(value: unknown): Data {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Data;
}
export function id(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(value)) invalid();
  return value;
}
export function version(value: unknown): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,17})$/.test(value)) invalid();
  return value;
}
export function policy(value: string | undefined, tier: string) {
  const config = value ? record(JSON.parse(value)) : {};
  const defaults: Record<string, number> = { free: 1, plus: 10, pro: 50, max: 200 };
  const limit = (config.maxBooks ? record(config.maxBooks)[tier] : undefined) ?? defaults[tier];
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 0) invalid();
  return { enabled: config.enabled === true, maxBooks: limit };
}
export type Policy = ReturnType<typeof policy>;
