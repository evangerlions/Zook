import { adminPath, requestJson } from "./admin-api-client";
import type {
  CodeReport,
  CodeType,
  PromotionInput,
} from "../../../../src/modules/ai-novel/invitations/invitation-admin";
export type { CodeRow, CodeType, PromotionInput } from "../../../../src/modules/ai-novel/invitations/invitation-admin";

const base = "/apps/ai_novel/invitations";

export function invitationReport(type: CodeType, search: string, page: number, availableOnly: boolean) {
  const params = new URLSearchParams({ type, search, offset: String((page - 1) * 25) });
  if (availableOnly) params.set("availableOnly", "true");
  return requestJson<CodeReport>(adminPath(base + "?" + params));
}

export function createPromotion(body: PromotionInput) {
  return requestJson<{ code: string }>(adminPath(base + "/promotions"), { method: "POST", body });
}

export function revokePromotion(code: string) {
  return requestJson<{ code: string }>(adminPath(base + "/promotions/revoke"), { method: "POST", body: { code } });
}
