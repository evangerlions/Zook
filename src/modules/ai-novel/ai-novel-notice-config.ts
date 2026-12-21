import { PublicContractValidator } from "../../generated/openapi/public-contract-validator.ts";
import { ApplicationError } from "../../shared/errors.ts";
import { AI_NOVEL_APP_ID } from "./ai-novel-constants.ts";

export function validateAiNovelNoticeConfig(appId: string, rawConfig: string): void {
  if (appId !== AI_NOVEL_APP_ID) return;

  const { notice, announcements } = JSON.parse(rawConfig) as Record<string, unknown>;
  if (announcements !== undefined) validateAnnouncements(announcements);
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

function validateAnnouncements(input: unknown): void {
  const result = PublicContractValidator.validateAiNovelAnnouncements(input);
  if (!result.ok) {
    throw new ApplicationError(400, "ADMIN_CONFIG_INVALID_JSON", 'Invalid announcements: ' + result.errors.join("; "));
  }
  const versions = new Set<number>();
  for (const entry of result.data) {
    if (versions.has(entry.version)) {
      throw new ApplicationError(400, "ADMIN_CONFIG_INVALID_JSON", "Announcement versions must be unique.");
    }
    versions.add(entry.version);
    if (entry.url !== undefined && !isNoticeLink(entry.url)) {
      throw new ApplicationError(400, "ADMIN_CONFIG_INVALID_JSON", "Announcement links require HTTPS without credentials.");
    }
  }
}

function isNoticeLink(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && !parsed.username && !parsed.password;
}
