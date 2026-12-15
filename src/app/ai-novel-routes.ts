import { tryHandleAiNovelInvitationRoutes } from "./ai-novel-invitation-routes.ts";
import { handleAiNovelToolUsage } from "./ai-novel-tool-usage-route.ts";
import { tryHandleAiNovelWebSearchRoutes } from "./ai-novel-web-search-routes.ts";
import { ApplicationError, isApplicationError } from "../shared/errors.ts";
import { getHeader } from "../shared/utils.ts";
import type { HttpRequest, HttpResponse } from "../shared/types.ts";
import { PublicContractValidator } from "../generated/openapi/public-contract-validator.ts";
import { resolveAiNovelRoutingIdentity } from "../modules/ai-novel/ai-novel-routing-identity.ts";
import type { BackendRouteContext } from "./backend-route-context.ts";
import {
  buildEncryptedAiErrorPayload,
  decryptAiRequestBody,
  encryptedAiResponse,
  encryptedAiStreamResponse,
  extractLocalAiDebugResponseText,
  handleEncryptedAiRequest,
  logEncryptedAiBusinessError,
  shouldExposeLocalAiDebugFields,
  shouldExposeLocalAiRequestDebugFields,
} from "./encrypted-ai-routes.ts";
import { tryHandleAiNovelDebugTraceRoutes } from "./ai-novel-debug-trace-routes.ts";
import { tryHandleAiNovelBillingRoutes } from "./ainovel-billing-routes.ts";
import { tryHandleAiNovelCreditsRoutes } from "./ai-novel-credits-routes.ts";

const chatCompletionsPath = "/api/v1/ai_novel/ai/chat-completions";
const embeddingsPath = "/api/v1/ai_novel/ai/embeddings";

export function isAiNovelInferenceRequest(request: Pick<HttpRequest, "method" | "path">): boolean {
  return request.method === "POST" && (request.path === chatCompletionsPath || request.path === embeddingsPath);
}

export async function tryHandleAiNovelRoutes(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown> | undefined> {
  if (request.method === "GET" && request.path === "/api/v1/ai_novel/models") {
    if (getHeader(request.headers, "authorization") !== undefined) {
      await this.authenticateProductRequest(request, "ai_novel");
    } else {
      const appId = getHeader(request.headers, "x-app-id");
      if (appId !== undefined) this.appAccessGuard.assertScope("ai_novel", appId);
    }
    return { ...this.ok(await this.aiNovelLlmService.getPublicModels(), request.requestId as string), headers: { "Cache-Control": "no-store" } };
  }
  if (request.method === "POST" && request.path === "/api/v1/ai_novel/tool-usage") {
    return await handleAiNovelToolUsage.call(this, request);
  }
  const searchResponse = await tryHandleAiNovelWebSearchRoutes.call(this, request);
  if (searchResponse) return searchResponse;
  const invitationResponse = await tryHandleAiNovelInvitationRoutes.call(this, request);
  if (invitationResponse) return invitationResponse;
  const creditsResponse = await tryHandleAiNovelCreditsRoutes.call(this, request);
  if (creditsResponse) return creditsResponse;
  const billingResponse = await tryHandleAiNovelBillingRoutes.call(
    this,
    request,
  );
  if (billingResponse) return billingResponse;
  const traceResponse = await tryHandleAiNovelDebugTraceRoutes.call(
    this,
    request,
  );
  if (traceResponse) return traceResponse;
  if (
    request.method === "GET" &&
    request.path === "/api/v1/ai_novel/statistics"
  )
    return await handleAiNovelStatistics.call(this, request);
  if (
    request.method === "POST" &&
    request.path === "/api/v1/ai_novel/statistics/snapshot"
  )
    return await handleAiNovelStatisticsSnapshot.call(this, request);
  if (
    request.method === "POST" &&
    request.path === "/api/v1/ai_novel/agent-skills/query"
  )
    return await handleAiNovelSkillQuery.call(this, request);
  if (
    request.method === "POST" &&
    request.path === "/api/v1/ai_novel/agent-skills/fetch"
  )
    return await handleAiNovelSkillFetch.call(this, request);
  if (
    request.method === "POST" &&
    request.path === chatCompletionsPath
  )
    return await handleAiNovelChatCompletions.call(this, request);
  if (
    request.method === "POST" &&
    request.path === embeddingsPath
  )
    return await handleAiNovelEmbeddings.call(this, request);
  return undefined;
}

export async function handleAiNovelStatistics(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown>> {
  const auth = await this.authenticateProductRequest(request, "ai_novel");
  return this.ok(
    await this.aiNovelStatisticsService.getStatistics(auth),
    request.requestId as string,
  );
}

export async function handleAiNovelStatisticsSnapshot(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown>> {
  const auth = await this.authenticateProductRequest(request, "ai_novel");
  const body = this.validationPipe.asObject(request.body);
  const validated = this.requireValidPublicContract(
    PublicContractValidator.validateAiNovelStatisticsSnapshot(body),
    request,
  );
  return this.ok(
    await this.aiNovelStatisticsService.recordSnapshot(auth, validated),
    request.requestId as string,
  );
}

export async function handleAiNovelSkillQuery(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown>> {
  return handleEncryptedAiRequest.call(this, request, async () => {
    return await this.aiNovelSkillService.query();
  });
}

export async function handleAiNovelSkillFetch(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown>> {
  return handleEncryptedAiRequest.call(this, request, async (body) => {
    return await this.aiNovelSkillService.fetch(body);
  });
}

export async function handleAiNovelChatCompletions(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown>> {
  const auth = await this.authenticateProductRequest(request, "ai_novel");
  const { keyId, plaintext } = await decryptAiRequestBody.call(this, request);
  const accountRegion = await this.resolveAccountRegion(
    request,
    "ai_novel",
    auth.userId,
  );
  const routingIdentity = resolveAiNovelRoutingIdentity(
    request.headers,
    auth.userId,
  );

  try {
    const parsed = JSON.parse(plaintext.toString("utf8"));
    const body = this.validationPipe.asObject(parsed);
    const stream = body.stream === true;
    if (!stream && body.stream !== undefined && body.stream !== false) {
      throw new ApplicationError(
        400,
        "REQ_INVALID_BODY",
        "stream must be a boolean when provided.",
      );
    }

    if (stream) {
      return encryptedAiStreamResponse.call(
        this,
        request,
        keyId,
        this.aiNovelLlmService.createChatCompletionStream(body, {
          exposeLocalDebug:
            shouldExposeLocalAiRequestDebugFields.call(this, request),
          captureConversationDebug:
            shouldExposeLocalAiDebugFields.call(this, request),
          requestId: request.requestId as string,
          userId: auth.userId,
          routingIdentity,
          locale: this.resolveRequestLocale(request),
          appVersion: getHeader(request.headers, "x-app-version"),
          accountRegion,
          signal: request.signal,
        }),
      );
    }

    const result = await this.aiNovelLlmService.createChatCompletion(body, {
      signal: request.signal,
      exposeLocalDebug: shouldExposeLocalAiRequestDebugFields.call(this, request),
      captureConversationDebug: shouldExposeLocalAiDebugFields.call(this, request),
      requestId: request.requestId as string,
      userId: auth.userId,
      routingIdentity,
      locale: this.resolveRequestLocale(request),
      appVersion: getHeader(request.headers, "x-app-version"),
      accountRegion,
    });
    const localDebugResponseText = extractLocalAiDebugResponseText.call(
      this,
      result,
    );
    return await encryptedAiResponse.call(
      this,
      request,
      keyId,
      {
        code: "OK",
        message: "success",
        data: result,
        requestId: request.requestId as string,
      },
      localDebugResponseText,
    );
  } catch (error) {
    const applicationError =
      error instanceof SyntaxError
        ? new ApplicationError(
            400,
            "REQ_INVALID_BODY",
            "Decrypted AI request body must be valid JSON.",
          )
        : error;
    if (!isApplicationError(applicationError)) {
      throw error;
    }

    logEncryptedAiBusinessError.call(
      this,
      request,
      applicationError,
      "response",
    );
    return await encryptedAiResponse.call(
      this,
      request,
      keyId,
      buildEncryptedAiErrorPayload.call(
        this,
        request,
        applicationError,
        request.requestId as string,
      ),
    );
  }
}

export async function handleAiNovelEmbeddings(
  this: BackendRouteContext,
  request: HttpRequest,
): Promise<HttpResponse<unknown>> {
  return handleEncryptedAiRequest.call(this, request, async (body, auth) => {
    return await this.aiNovelLlmService.createEmbeddings(body, {
      signal: request.signal,
      locale: this.resolveRequestLocale(request),
      appVersion: getHeader(request.headers, "x-app-version"),
      requestId: request.requestId as string,
      userId: auth.userId,
      routingIdentity: resolveAiNovelRoutingIdentity(
        request.headers,
        auth.userId,
      ),
    });
  });
}
