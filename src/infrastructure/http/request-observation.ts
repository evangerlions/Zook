import type { ServerResponse } from "node:http";
import type { RequestLoggingInterceptor } from "../../core/interceptors/request-logging.interceptor.ts";
import { requestDiagnostics } from "../../core/interceptors/request-diagnostics.ts";
import { randomId } from "../../shared/utils.ts";
import type { HttpRequest, HttpResponse } from "../../shared/types.ts";

/** Attach a single terminal observer before body parsing or authentication.
 * Finish and close can both fire; no logging IO is awaited by the handler. */
export function observeHttpRequest(
  response: ServerResponse,
  method: string,
  path: string,
  headers: HttpRequest["headers"],
  logger: RequestLoggingInterceptor,
) {
  const startedAt = Date.now();
  const diagnostics = requestDiagnostics(headers, true);
  const request: HttpRequest = {
    method, path, headers, requestId: randomId("req"), diagnostics,
  };
  let handled: HttpResponse<unknown> | undefined;
  let recorded = false;
  let skip = false;
  const record = (finished: boolean) => {
    if (recorded || skip) return;
    recorded = true;
    diagnostics.outcome ??= finished ? "finished" : "aborted";
    if (!finished) diagnostics.reason ??= "CLIENT_CONNECTION_CLOSED";
    const statusCode = finished || response.headersSent ? response.statusCode : 499;
    try {
      logger.log(request, {
        statusCode,
        body: handled?.body ?? {
          code: diagnostics.reason ?? (statusCode >= 400 ? "HTTP_REQUEST_FAILED" : "OK"),
          message: "", data: null, requestId: request.requestId!,
        },
      }, Date.now() - startedAt);
    } catch {
      // The logging endpoint can never affect or crash an HTTP response.
    }
  };
  response.once("finish", () => record(true));
  response.once("close", () => record(response.writableFinished));
  response.setHeader("X-Request-Id", request.requestId!);
  return {
    request, diagnostics,
    setHandled(result: HttpResponse<unknown>) { handled = result; },
    skip() { skip = true; },
  };
}
