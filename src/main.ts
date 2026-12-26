import { init } from "./infrastructure/runtime/init.ts";
import { startAlipayRecovery } from "./services/ainovel-alipay-recovery.ts";
import { createApiHttpServer } from "./api-http-server.ts";

const port = Number(process.env.PORT ?? 3100);
const runtime = await init({
  serviceName: "api",
  emitLogs: true,
});
const alipayRecovery = startAlipayRecovery(
  () => runtime.services.aiNovelBillingService.alipay.recoverOrders(), runtime.logger,
);
const server = createApiHttpServer(runtime);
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
    const normalizedHeaders = normalizeHeaders(request.headers);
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
        requestId: normalizedHeaders["x-request-id"],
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
    const handled = await runtime.app.handle({
      method,
      path: url.pathname,
      headers: normalizedHeaders,
      query: Object.fromEntries(url.searchParams.entries()),
      body: await (feedbackPolicy ? withFeedbackBodyDeadline(reading) : reading),
      hostname: request.headers.host?.split(":")[0],
      ipAddress,
      trustedProxy: clientAddress.trustedProxy,
      signal: requestCancellation.signal,
    });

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
      Object.entries(buildCorsHeaders(corsDecision.origin)).forEach(([key, value]) => response.setHeader(key, value));
      writeFeedbackIngressError(response, ingressError);
      return;
    }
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
        requestId: "req_invalid_json",
      }),
    );
  } finally {
    releaseFeedback?.();
  }
});
>>>>>>> feature/lighttick-november-integration

server.listen(port, () => {
  runtime.logger.info("api started", {
    path: "bootstrap",
    statusCode: 200,
  });
});

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    const recoveryStopped = alipayRecovery.stop();
    server.close(() => {
      void recoveryStopped.then(() => runtime.close())
        .then(() => process.exit(0), () => process.exit(1));
    });
  });
}
