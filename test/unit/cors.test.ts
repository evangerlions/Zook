import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCorsHeaders,
  buildCorsPreflightHeaders,
  resolveCorsDecision,
} from "../../src/infrastructure/http/cors.ts";

test("cors allowlist accepts local and deployed web origins", () => {
  assert.deepEqual(resolveCorsDecision("http://localhost:59986"), {
    allowed: true,
    origin: "http://localhost:59986",
  });
  assert.deepEqual(resolveCorsDecision("http://127.0.0.1:3211"), {
    allowed: true,
    origin: "http://127.0.0.1:3211",
  });
  assert.deepEqual(resolveCorsDecision("https://app-dev.youwoai.net"), {
    allowed: true,
    origin: "https://app-dev.youwoai.net",
  });
  for (const origin of [
    "https://youwoai.cn",
    "https://orangewrite.cn",
    "https://orangewrite.com",
    "https://www.orangewrite.com",
  ]) {
    assert.deepEqual(resolveCorsDecision(origin), {
      allowed: true,
      origin,
    });
  }
});

test("cors allowlist rejects unknown origins and allows missing origin", () => {
  assert.deepEqual(resolveCorsDecision(), { allowed: true });
  for (const origin of ["https://evil.example.com", "http://youwoai.cn", "https://youwoai.cn.example.com"]) {
    assert.deepEqual(resolveCorsDecision(origin), { allowed: false, origin });
  }
});

test("cors headers include credential and preflight metadata", () => {
  assert.deepEqual(buildCorsHeaders("http://localhost:59986"), {
    "Access-Control-Allow-Origin": "http://localhost:59986",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Expose-Headers": "X-Request-Id, Retry-After, X-Sentry-Rate-Limits",
    Vary: "Origin",
  });

  assert.deepEqual(buildCorsPreflightHeaders("http://localhost:59986"), {
    "Access-Control-Allow-Origin": "http://localhost:59986",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Expose-Headers": "X-Request-Id, Retry-After, X-Sentry-Rate-Limits",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Content-Type, Authorization, X-Sync-Epoch, Idempotency-Key, If-Match, X-App-Id, X-Billing-Environment, X-Platform, X-App-Version, X-Identity-Schema-Version, X-Request-Id, X-App-Locale, X-App-Country-Code, X-Did, X-Uid, X-App-Region, X-Refresh-Attempt, X-Log-Claim-Token, X-Log-Key-Id, X-Log-Enc, X-Log-Nonce, X-Log-Content, X-Log-Task-Id, X-Log-Line-Count, X-Log-Plain-Bytes, X-Log-Compressed-Bytes, X-Sentry-Auth, Content-Encoding",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
  });
});

test("cors preflight reflects requested headers when browser sends custom request headers", () => {
  assert.deepEqual(
    buildCorsPreflightHeaders(
      "http://localhost:59986",
      "authorization, content-type, x-did, x-log-enc, content-encoding",
    ),
    {
      "Access-Control-Allow-Origin": "http://localhost:59986",
      "Access-Control-Allow-Credentials": "true",
      "Access-Control-Expose-Headers": "X-Request-Id, Retry-After, X-Sentry-Rate-Limits",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "authorization, content-type, x-did, x-log-enc, content-encoding",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
    },
  );
});

test("Sleep browser preflight authorizes raw-record PUT and private sync headers", () => {
  const requested = "authorization, content-type, x-sync-epoch, idempotency-key, if-match";
  const preflight = buildCorsPreflightHeaders("https://app-dev.youwoai.net", requested);
  assert.ok(preflight["Access-Control-Allow-Methods"].split(/,\s*/).includes("PUT"));
  assert.equal(preflight["Access-Control-Allow-Headers"], requested);
  const defaults = buildCorsPreflightHeaders("https://app-dev.youwoai.net")["Access-Control-Allow-Headers"].toLowerCase().split(/,\s*/);
  for (const header of ["x-sync-epoch", "idempotency-key", "if-match"]) assert.ok(defaults.includes(header), header);
});

test("browser preflight permits the shared identity schema header for JSON and SSE requests", () => {
  const defaults = buildCorsPreflightHeaders("https://orangewrite.cn")["Access-Control-Allow-Headers"]
    .toLowerCase().split(/,\s*/);
  assert.ok(defaults.includes("x-identity-schema-version"));
  const requested = "authorization, content-type, x-identity-schema-version";
  assert.equal(buildCorsPreflightHeaders("https://orangewrite.com", requested)["Access-Control-Allow-Headers"], requested);
});
