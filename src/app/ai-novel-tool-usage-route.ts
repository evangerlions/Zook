import { PublicContractValidator } from "../generated/openapi/public-contract-validator.ts";
import { resolveAiNovelChatScene } from "../modules/ai-novel/ai-novel-llm-scenes.ts";
import { ApplicationError } from "../shared/errors.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";
import { handleEncryptedAiRequest } from "./encrypted-ai-routes.ts";

export async function handleAiNovelToolUsage(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown>> {
  return handleEncryptedAiRequest.call(this, request, async (body, auth) => {
    const { sceneKey, events } = parseAiNovelToolUsage(body);
    await this.getLlmToolUsageStore().record(auth.appId, sceneKey, events);
    return { accepted: true };
  });
}

function parseAiNovelToolUsage(body: Record<string, unknown>) {
  const validated = PublicContractValidator.validateAiNovelToolUsage(body);
  if (!validated.ok) {
    throw new ApplicationError(400, "REQ_INVALID_BODY", "Invalid tool usage batch.");
  }
  const { sceneKey, events } = validated.data;
  if (events.some(({ toolName, skillName }) => skillName !== undefined && toolName !== "read")) {
    throw new ApplicationError(400, "REQ_INVALID_BODY", "Only read can report a skill load.");
  }
  return { sceneKey: resolveAiNovelChatScene(sceneKey).sceneKey, events };
}
