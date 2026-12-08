import { PublicContractValidator } from "../../generated/openapi/public-contract-validator.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { AI_NOVEL_APP_ID } from "./ai-novel-constants.ts";

export function validateAiNovelNoticeConfig(appId: string, rawConfig: string): void {
  if (appId !== AI_NOVEL_APP_ID) return;

  const notice: unknown = (JSON.parse(rawConfig) as Record<string, unknown>).notice;
  if (notice == null) return;

  const result = PublicContractValidator.validateAiNovelNotice(notice);
  if (!result.ok) {
    throw new ApplicationError(
      400,
      "ADMIN_CONFIG_INVALID_JSON",
      `Invalid notice configuration: ${result.errors.join("; ")}.`,
    );
  }

  const url = result.data.url;
  if (url !== undefined && !isNoticeLink(url)) {
    throw new ApplicationError(
      400,
      "ADMIN_CONFIG_INVALID_JSON",
      "Notice url must be an HTTPS URL without credentials.",
    );
  }
}

function isNoticeLink(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && !parsed.username && !parsed.password;
}
