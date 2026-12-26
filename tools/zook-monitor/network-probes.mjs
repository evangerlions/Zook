import { execFile } from "node:child_process";
import { isIPv4 } from "node:net";
import { promisify } from "node:util";

const execute = promisify(execFile);
const domestic = ["www.baidu.com", "www.qq.com", "www.taobao.com"];
const overseas = ["github.com", "www.microsoft.com", "www.cloudflare.com"];
const metrics = "%{http_code} %{time_namelookup} %{time_connect} %{time_appconnect} %{time_starttransfer} %{time_total}";
const reasons = new Map([
  [5, "proxy_dns"], [6, "dns"], [7, "connect"], [28, "timeout"], [35, "tls"],
  [52, "empty_reply"], [55, "send"], [56, "receive"], [60, "certificate"], [92, "http2"],
]);

function options(timeout) {
  return { timeout, killSignal: "SIGKILL", maxBuffer: 4096, env: { LC_ALL: "C" } };
}

// curl's timestamps are cumulative. Missing milestones must not look like zero latency.
function timings(line) {
  const values = line?.trim().split(/\s+/).map(Number);
  if (values?.length !== 6 || values.some(n => !Number.isFinite(n) || n < 0)) return {};
  const [httpStatus, dns, tcp, tls, first, total] = values;
  const elapsed = (end, start) => end > 0 && end >= start ? Math.round((end - start) * 1000) : null;
  return {
    httpStatus: httpStatus || null, ms: Math.round(total * 1000),
    dnsMs: elapsed(dns, 0), tcpMs: elapsed(tcp, dns), tlsMs: elapsed(tls, tcp),
    httpMs: elapsed(first, tls),
  };
}

async function probe(host, proxied, deadlineMs, run) {
  const route = proxied ? ["--proxy", "http://127.0.0.1:7897"] : ["--noproxy", "*"];
  // QQ returns 501 for HEAD /, while its icon endpoint supports HEAD.
  const path = host === "www.qq.com" ? "/favicon.ico" : "/";
  const args = ["-q", "--silent", "--http1.1", "--head", "--output", "/dev/null", "--write-out", metrics,
    "--max-time", String(deadlineMs / 1000), ...route, "https://" + host + path];
  try {
    const { stdout } = await run("/usr/bin/curl", args, options(deadlineMs));
    const times = timings(stdout);
    if (!(times.httpStatus >= 200 && times.httpStatus < 600)) {
      return { host, status: "unknown", reason: "invalid_result" };
    }
    // A HEAD refusal or a site error still establishes HTTPS connectivity.
    return { host, status: "ok", ...times, ...(times.httpStatus >= 400 && { reason: "http_error" }) };
  } catch (error) {
    const reason = error.killed ? "timeout" : reasons.get(error.code);
    return { host, status: reason ? "down" : "unknown", reason: reason ?? "probe_error",
      ...(error.killed ? { ms: deadlineMs } : timings(error.stdout)) };
  }
}

async function probeGateway(deadlineMs, run) {
  const start = performance.now();
  let device;
  try {
    const { stdout } = await run("/sbin/route", ["-n", "get", "default"], options(deadlineMs));
    device = stdout.match(/^\s*interface:\s*([a-zA-Z]+[0-9]+)\s*$/m)?.[1];
    const address = stdout.match(/^\s*gateway:\s*(\S+)/m)?.[1];
    if (!isIPv4(address)) return { status: "unknown", interface: device, reason: "no_ipv4_gateway" };
    const budget = Math.floor(deadlineMs - (performance.now() - start));
    if (budget <= 0) return { status: "unknown", interface: device, reason: "route_timeout" };
    const result = await run("/sbin/ping", ["-n", "-c", "1", "-W", String(budget), address], options(budget));
    const latency = result.stdout.match(/time[=<]([\d.]+) ms/);
    return { status: "ok", interface: device, ms: latency ? Number(latency[1]) : null };
  } catch (error) {
    if (device && (error.killed || error.code === 2)) {
      return { status: "down", interface: device, reason: "no_echo" };
    }
    return { status: "unknown", interface: device, reason: "probe_error" };
  }
}

// Same fixed-size object on two independent CDNs. Never execute or retain the body.
async function download(host, deadlineMs, run) {
  const args = ["-q", "--silent", "--http1.1", "--noproxy", "*", "--output", "/dev/null",
    "--max-filesize", "98304", "--max-time", String(deadlineMs / 1000),
    "--write-out", metrics + " %{size_download} %{speed_download}",
    "https://" + host + "/ajax/libs/jquery/3.7.1/jquery.min.js"];
  let line, timedOut = false;
  try {
    line = (await run("/usr/bin/curl", args, options(deadlineMs + 300))).stdout;
  } catch (e) {
    timedOut = e.code === 28;
    if (!timedOut) return { host, status: "unknown", reason: reasons.get(e.code) ?? "probe_error" };
    line = e.stdout;
  }
  const values = line?.trim().split(/\s+/).map(Number);
  if (values?.length !== 8 || values.some(n => !Number.isFinite(n) || n < 0)) {
    return { host, status: "unknown", reason: "invalid_result" };
  }
  const times = timings(values.slice(0, 6).join(" "));
  const [first, total, bytes, speed] = values.slice(4);
  const transferMs = first > 0 && total >= first ? Math.round((total - first) * 1000) : null;
  const evidence = { host, ...times, ttfbMs: first ? Math.round(first * 1000) : null,
    transferMs, bytes, bytesPerSecond: Math.round(speed) };
  if (timedOut && (!times.httpStatus || times.httpStatus === 200)) {
    return { ...evidence, status: "down", reason: "timeout" };
  }
  if (times.httpStatus !== 200 || bytes !== 87533 || transferMs === null) {
    return { ...evidence, status: "unknown", reason: "unexpected_resource" };
  }
  return transferMs >= 3000 && speed < 16384
    ? { ...evidence, status: "down", reason: "slow_transfer" }
    : { ...evidence, status: "ok" };
}

export async function sampleNetwork({ deadlineMs = 3000, diagnostics = false } = {}, run = execute) {
  const direct = host => probe(host, false, deadlineMs, run);
  const [cn, global, gateway, proxy, downloads] = await Promise.all([
    Promise.all(domestic.map(direct)),
    Promise.all(overseas.map(direct)),
    probeGateway(deadlineMs, run),
    diagnostics ? probe("www.cloudflare.com", true, deadlineMs, run) : { status: "unknown", reason: "not_sampled" },
    diagnostics ? Promise.all(["cdn.bootcdn.net", "cdnjs.cloudflare.com"].map(
      host => download(host, deadlineMs, run))) : undefined,
  ]);
  return { domestic: cn, global, gateway, proxy,
    ...(downloads && { downloads: { domestic: downloads[0], global: downloads[1] } }) };

}
