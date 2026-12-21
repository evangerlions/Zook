import test from "node:test";
import assert from "node:assert/strict";
import { sampleNetwork } from "./network-probes.mjs";

const route = { stdout: "gateway: 192.0.2.1\ninterface: en1\n" };
const ok = { stdout: "200 0.010 0.025 0.045 0.085 0.099" };

test("six parallel direct HEADs with isolated environment and separate timing stages", async () => {
  const calls = [];
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === "/sbin/route") return route;
    if (command === "/sbin/ping") return { stdout: "time=3.25 ms" };
    return ok;
  };
  const pending = sampleNetwork({}, run);
  const direct = calls.filter(c => c.command === "/usr/bin/curl");
  assert.equal(direct.length, 6);
  assert.equal(new Set(direct.map(c => c.args.at(-1))).size, 6);
  for (const { args, options } of direct) {
    assert.equal(args[0], "-q");
    assert.ok(args.includes("--head") && args.includes("--noproxy") && !args.includes("--proxy"));
    assert.equal(options.timeout, 3000);
    assert.deepEqual(options.env, { LC_ALL: "C" });
  }
  const result = await pending;
  assert.equal(result.domestic.length, 3);
  assert.equal(result.global.length, 3);
  assert.deepEqual(result.domestic[0], { host: "www.baidu.com", status: "ok", httpStatus: 200,
    ms: 99, dnsMs: 10, tcpMs: 15, tlsMs: 20, httpMs: 40 });
  assert.deepEqual(result.gateway, { status: "ok", interface: "en1", ms: 3.25 });
  assert.equal(result.proxy.reason, "not_sampled");
});

test("timeouts and DNS errors are isolated; a HEAD rejection proves connectivity; no secrets retained", async () => {
  const failure = code => Object.assign(new Error("private 192.0.2.1"), { code, stderr: "private" });
  const result = await sampleNetwork({ diagnostics: true }, async (command, args) => {
    if (command === "/sbin/route") return route;
    if (command === "/sbin/ping") throw failure(2);
    if (args.includes("--proxy")) return ok;
    switch (new URL(args.at(-1)).hostname) {
      case "www.baidu.com": throw failure(6);
      case "www.qq.com": return { stdout: "405 0.1 0.2 0.3 0.4 0.5" };
      case "www.taobao.com": throw Object.assign(failure(28), { stdout: "000 0.01 0.02 0 0 3" });
      case "github.com": throw failure("ENOENT");
      case "www.microsoft.com": return { stdout: "invalid" };
      default: throw Object.assign(failure(null), { killed: true });
    }
  });
  assert.deepEqual(result.domestic.map(item => item.status), ["down", "ok", "down"]);
  assert.equal(result.domestic[0].reason, "dns");
  assert.equal(result.domestic[1].httpStatus, 405);
  assert.equal(result.domestic[2].tlsMs, null);
  assert.deepEqual(result.global.map(item => item.status), ["unknown", "unknown", "down"]);
  assert.equal(result.global[2].ms, 3000);
  assert.equal(result.proxy.status, "ok");
  assert.equal(result.gateway.reason, "no_echo");
  assert.doesNotMatch(JSON.stringify(result), /private|192\.0\.2\.1|127\.0\.0\.1/);
});
