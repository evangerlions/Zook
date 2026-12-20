import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { sampleOrigin } from "./origin-probe.mjs";

const ok = { status: "ok", httpStatus: 200, ms: 2 };
const fake = appConfig => async () => ({ stdout: JSON.stringify({ process: ok, appConfig }) });

test("origin runs both production reads over a restricted SSH session and omits response bodies", async () => {
  const result = await sampleOrigin({ deadlineMs: 2500, execute: async (file, args, options) => {
    assert.equal(file, "/usr/bin/ssh");
    assert.equal(args.at(-2), "u43");
    assert.equal(options.timeout, 2500);
    for (const option of ["BatchMode=yes", "StrictHostKeyChecking=yes", "ClearAllForwardings=yes", "ForwardAgent=no"]) {
      assert.ok(args.includes(option));
    }
    const script = args.at(-1).split("\n").slice(1, -1).join("\n");
    // Run the actual remote parser against a fake local HTTP client.
    const mock = `
import http.client, io
class Client:
    def __init__(self, host, port, timeout):
        assert host == "127.0.0.1" and port == 3100
    def request(self, method, path, headers):
        assert method == "GET" and headers["Host"] == "app.youwoai.net"
        self.path = path
    def getresponse(self):
        payload = {"/api/health": b'{"data":{"status":"ok"}}',
                   "/api/v1/ai_novel/public/config": b'{"data":{"config":{"private":"omit"}}}'}
        response = io.BytesIO(payload[self.path])
        response.status = 200
        return response
    def close(self): pass
http.client.HTTPConnection = Client
`;
    return promisify(execFile)("/usr/bin/python3", ["-I", "-B", "-c", mock + script]);
  } });
  assert.equal(result.status, "ok");
  assert.equal(result.appConfig.httpStatus, 200);
  assert.equal(result.process.httpStatus, 200);
  assert.ok(!JSON.stringify(result).includes("private"));
});

test("SSH failures, deadlines and malformed probes remain unknown", async () => {
  for (const execute of [
    async () => { throw new Error("private"); },
    async () => { throw Object.assign(new Error("private"), { killed: true }); },
    async () => ({ stdout: "not JSON" }),
    fake({ ...ok, status: "unexpected" }),
    fake({ ...ok, httpStatus: 503 }),
    fake({ status: "unknown", reason: "origin_timeout", ms: 1500 }),
  ]) {
    const result = await sampleOrigin({ execute });
    assert.equal(result.status, "unknown");
    assert.ok(!JSON.stringify(result).includes("private"));
  }
});

test("a confirmed local service failure is down even when the other check is healthy", async () => {
  for (const check of [
    { status: "down", reason: "http", httpStatus: 503, ms: 4 },
    { status: "down", reason: "invalid_response", httpStatus: 200, ms: 8 },
    { status: "down", reason: "connection_refused", ms: 1 },
  ]) {
    const result = await sampleOrigin({ execute: fake(check) });
    assert.equal(result.status, "down");
    assert.equal(result.appConfig.reason, check.reason);
    assert.equal(result.appConfig.httpStatus, check.httpStatus);
  }
});
