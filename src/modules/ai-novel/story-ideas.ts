import { record, storyIdeas, storyLocales, storyIdeasError } from "../../shared/story-ideas.ts";
import { badRequest } from "../../shared/errors.ts";
import { isAiNovelClientVersionAtLeast } from "./ai-novel-client-version.ts";

export function validateStoryIdeas(json: string) {
  if (storyIdeasError(JSON.parse(json))) {
    badRequest("REQ_INVALID_BODY", "Expected supported story locales, genre strings and unique non-empty prompts.");
  }
}

export function projectKickoff(config: Record<string, unknown>, version?: string) {
  if (!record(config.kickoff)) return;
  const {storyIdeasI18n, recommendedPrompts, recommendedPromptsI18n, ...rest} = config.kickoff;
  if (isAiNovelClientVersionAtLeast(version, "2.0.0")) {
    config.kickoff = rest;
    return;
  }
  delete config.kickoff.bookCoverIds;
  delete config.kickoff.storyIdeasI18n;
  if (!record(storyIdeasI18n)) return;
  const localized = record(recommendedPromptsI18n) ? {...recommendedPromptsI18n} : {};
  for (const locale of storyLocales) {
    if (!storyIdeasI18n[locale]) continue;
    const prompts = storyIdeas({storyIdeasI18n}, locale).map(item => item.prompt);
    localized[locale] = prompts;
    if (locale === "zh-CN") config.kickoff.recommendedPrompts = prompts;
  }
  config.kickoff.recommendedPromptsI18n = localized;
}
