import { RequestLoggingInterceptor } from "./core/interceptors/request-logging.interceptor.ts";
import { observeHttpRequest } from "./infrastructure/http/request-observation.ts";
import { isFeishuIntegrationPath } from "./app/feishu-integration-routes.ts";
import { createServer } from "node:http";
import { buildCorsHeaders, buildCorsPreflightHeaders, resolveCorsDecision } from "./infrastructure/http/cors.ts";
import { resolveClientAddress } from "./infrastructure/http/client-ip.ts";
import { readRequestBody, RequestBodyTooLargeError } from "./infrastructure/http/request-body.ts";
import { FeedbackIngress, FeedbackIngressError, feedbackIngressPolicy, holdFeedbackSlotThroughResponse, withFeedbackBodyDeadline, writeFeedbackIngressError } from "./infrastructure/http/feedback-ingress.ts";
import { encodeHttpResponseBody } from "./infrastructure/http/response-body.ts";
import type { init } from "./infrastructure/runtime/init.ts";
import { isTelemetryPath } from "./modules/telemetry/telemetry-gateway.ts";
import type { TelemetryGatewayResponse } from "./modules/telemetry/telemetry-gateway-types.ts";

function normalizeHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [
      key,
      Array.isArray(value) ? value.join(",") : value,
    ]),
  );
}

function writeTelemetryResponse(
  response: import("node:http").ServerResponse,
  handled: TelemetryGatewayResponse,
  origin?: string,
): void {
  response.statusCode = handled.statusCode;
  response.setHeader("X-Request-Id", handled.requestId);
  Object.entries(buildCorsHeaders(origin)).forEach(([key, value]) => response.setHeader(key, value));
  Object.entries(handled.headers ?? {}).forEach(([key, value]) => response.setHeader(key, value));
  response.end(handled.body ? Buffer.from(handled.body) : undefined);
}

export function createApiHttpServer(runtime: Awaited<ReturnType<typeof init>>) {
const feedbackIngress = new FeedbackIngress();
const terminalLogger = new RequestLoggingInterceptor(runtime.logger);

return createServer(async (request, response) => {
  const requestCancellation = new AbortController();
  request.once("aborted", () => requestCancellation.abort());
  response.once("close", () => {
    if (!response.writableEnded) requestCancellation.abort();
  });
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const normalizedHeaders = normalizeHeaders(request.headers);
  const observation = observeHttpRequest(response, request.method ?? "GET", url.pathname, normalizedHeaders, terminalLogger);
  const observedRequest = observation.request;
  const diagnostic = observation.diagnostics;
  const originHeader = Array.isArray(request.headers.origin) ? request.headers.origin[0] : request.headers.origin;
  const corsDecision = resolveCorsDecision(originHeader);

  if (!corsDecision.allowed) {
    diagnostic.reason = "REQ_CORS_BLOCKED";
    response.statusCode = 403;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(
      JSON.stringify({
        code: "REQ_CORS_BLOCKED",
        message: `CORS blocked: ${corsDecision.origin}`,
        data: null,
        requestId: observedRequest.requestId,
      }),
    );
    return;
  }

  if ((request.method ?? "GET").toUpperCase() === "OPTIONS") {
    const requestedHeaders =
      Array.isArray(request.headers["access-control-request-headers"])
        ? request.headers["access-control-request-headers"][0]
        : request.headers["access-control-request-headers"];
    Object.entries(buildCorsPreflightHeaders(corsDecision.origin, requestedHeaders)).forEach(([key, value]) => {
      response.setHeader(key, value);
    });
    observation.skip();
    response.statusCode = 204;
    response.end();
    return;
  }

  const method = request.method ?? "GET";
  const feedbackPolicy = feedbackIngressPolicy(method, url.pathname);
  const otherBodyLimit = isFeishuIntegrationPath(url.pathname) || url.pathname === "/api/v1/ai_novel/billing/webhooks/alipay"
    ? 16 * 1024 : method === "POST" && url.pathname === "/api/v1/lighttick/backups/preflight" ? 8 * 1024 ** 2 : undefined;
  let releaseFeedback: (() => void) | undefined;
  try {
    if (feedbackPolicy) {
      releaseFeedback = holdFeedbackSlotThroughResponse(response, feedbackIngress.acquire(request, feedbackPolicy));
    }
    const clientAddress = resolveClientAddress(
      request.headers["x-forwarded-for"],
      request.socket.remoteAddress,
    );
    const ipAddress = clientAddress.ipAddress;
    if (isTelemetryPath(url.pathname)) {
      const handled = await runtime.telemetryGateway.handle({
        method,
        path: url.pathname,
        query: url.searchParams,
        headers: normalizedHeaders,
        body: request,
        discardBody: () => request.resume(),
        ipAddress,
        requestId: observedRequest.requestId,
      });
      if (
        requestCancellation.signal.aborted ||
        response.destroyed ||
        response.writableEnded
      ) {
        return;
      }
      writeTelemetryResponse(response, handled, corsDecision.origin);
      return;
    }

    const reading = readRequestBody(
      feedbackPolicy ? request.iterator({ destroyOnReturn: false }) : request,
      normalizedHeaders["content-type"],
      feedbackPolicy?.maxBytes ?? otherBodyLimit,
    );
    Object.assign(observedRequest, {
      method,
      query: Object.fromEntries(url.searchParams.entries()),
      body: await (feedbackPolicy ? withFeedbackBodyDeadline(reading) : reading),
      hostname: request.headers.host?.split(":")[0],
      ipAddress,
      trustedProxy: clientAddress.trustedProxy,
      signal: requestCancellation.signal,
    });
    const handled = await runtime.app.handle(observedRequest);
    observation.setHandled(handled);

    if (
      requestCancellation.signal.aborted ||
      response.destroyed ||
      response.writableEnded
    ) {
      return;
    }
    response.statusCode = handled.statusCode;
    response.setHeader("Content-Type", handled.contentType ?? "application/json; charset=utf-8");
    Object.entries(buildCorsHeaders(corsDecision.origin)).forEach(([key, value]) => {
      response.setHeader(key, value);
    });
    Object.entries(handled.headers ?? {}).forEach(([key, value]) => {
      response.setHeader(key, value);
    });
    if (handled.streamBody) {
      response.flushHeaders();
      try {
        for await (const chunk of handled.streamBody) {
          if (
            requestCancellation.signal.aborted ||
            response.destroyed ||
            response.writableEnded
          ) {
            break;
          }
          response.write(chunk);
        }
      } catch {
        diagnostic.outcome = "stream_error";
        diagnostic.reason = "STREAM_WRITE_FAILED";
        response.destroy();
      } finally {
        if (!requestCancellation.signal.aborted) requestCancellation.abort();
      }
      if (!response.writableEnded && !response.destroyed) response.end();
      return;
    }

    if (!response.destroyed && !response.writableEnded) {
      response.end(handled.rawBody ?? encodeHttpResponseBody(handled.body, handled.contentType));
    }
  } catch (error) {
    if (
      requestCancellation.signal.aborted ||
      response.destroyed ||
      response.writableEnded
    ) {
      return;
    }
    const ingressError = error instanceof FeedbackIngressError ? error :
      feedbackPolicy && error instanceof RequestBodyTooLargeError ? new FeedbackIngressError(413) : undefined;
    if (ingressError) {
      diagnostic.reason = "REQ_INGRESS_" + ingressError.status;
      Object.entries(buildCorsHeaders(corsDecision.origin)).forEach(([key, value]) => response.setHeader(key, value));
      writeFeedbackIngressError(response, ingressError);
      return;
    }
    diagnostic.reason = "REQ_INVALID_BODY";
    response.statusCode = 400;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    Object.entries(buildCorsHeaders(corsDecision.origin)).forEach(([key, value]) => {
      response.setHeader(key, value);
    });
    response.end(
      JSON.stringify({
        code: "REQ_INVALID_BODY",
        message: error instanceof Error ? error.message : "Invalid JSON body.",
        data: null,
        requestId: observedRequest.requestId,
      }),
    );
  } finally {
    releaseFeedback?.();
  }
});

}
