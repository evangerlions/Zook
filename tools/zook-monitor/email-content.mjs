import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { getJson } from "./incidents.mjs";

// Incident evidence may contain user input, URLs, error bodies or credentials.
// Only render fixed labels, recognized enums and finite measurements.
const reasons = new Map(Object.entries({
  shared_transfer_failure: "国内外下载均异常", slow_transfer: "下载缓慢",
  timeout: "超时", network: "连接失败", invalid_response: "响应结构异常",
  origin_failure: "源站异常", public_response_error: "公网响应异常",
  public_path_failure: "公网链路异常", isolated_zook_failure: "公网探测异常",
  local_connectivity: "本地网络异常", regional_connectivity: "区域网络异常",
  insufficient_evidence: "证据不足", public_ok: "公网正常",
  http_401: "鉴权失败", http_403: "权限不足", monitor_profile_required: "需只读凭据",
}));
const statuses = new Map([["ok", "正常"], ["down", "异常"], ["unknown", "未知"], ["not configured", "未配置"], ["not_checked", "未探测"]]);
const phases = new Map([["opened", "告警触发"], ["resolved", "已恢复"], ["investigated", "排查结果"], ["emergency", "应急处理"]]);
const backupFlags = new Map(Object.entries({
  unavailable: "状态不可读", walWarning: "WAL 异常", oldBase: "基础备份过旧",
  oldLogical: "逻辑备份过旧", failed: "备份失败", lowSpace: "存储空间不足", stale: "备份不够新",
}));
const time = ms => new Date(ms + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
const valid = n => Number.isFinite(n) && n >= 0;
const number = n => valid(n) ? n : "未知";
const state = probe => statuses.get(probe?.status) ?? "未知";

function probeLine(label, check) {
  const values = [label, state(check), reasons.get(check?.reason)];
  if (Number.isInteger(check?.httpStatus)) values.push(`HTTP ${check.httpStatus}`);
  if (valid(check?.ms)) values.push(`${check.ms} ms`);
  if (valid(check?.headersMs)) values.push(`响应头 ${check.headersMs} ms`);
  if (["gzip", "br", "zstd", "identity", "deflate"].includes(check?.encoding)) values.push(check.encoding);
  if (valid(check?.deadlineMs)) values.push(`限时 ${check.deadlineMs} ms`);
  return values.filter(Boolean).join(" ");
}

function details(checks) {
  const lines = [];
  if (checks?.appConfig) lines.push(probeLine("公网 appConfig /api/v1/ai_novel/public/config", checks.appConfig));
  if (checks?.process) lines.push(probeLine("公网 process /api/health", checks.process));
  if (checks?.sql) {
    const { pool, blockers } = checks.sql.data ?? {};
    lines.push(probeLine("SQL", checks.sql));
    if (pool) lines.push(`连接池等待 ${number(pool.waiting)}，总连接 ${number(pool.total)}，空闲 ${number(pool.idle)}`);
    if (blockers) lines.push(`阻塞会话 ${number(blockers.blockedSessions)}，最长空闲事务 ${number(blockers.oldestIdleTransactionMs)} ms`);
  }
  const net = checks?.network?.data;
  if (net) {
    lines.push(`网络对照 国内 ${number(net.domesticOk)}/3，海外 ${number(net.globalOk)}/3，${reasons.get(net.reason) ?? "未定性"}`);
    for (const [key, label] of [["domestic", "国内"], ["global", "海外"]]) {
      const d = net.downloads?.[key];
      if (!d) continue;
      lines.push(probeLine(label + "下载", d),
        `DNS/TCP/TLS/首字节/下载(ms) ${[d.dnsMs,d.tcpMs,d.tlsMs,d.ttfbMs,d.transferMs].map(number).join("/")}，` +
        `${number(d.bytes)} B，平均 ${number(d.bytesPerSecond)} B/s`);
    }
    if (net.origin?.appConfig || net.origin?.process) {
      lines.push(probeLine("源站 appConfig", net.origin?.appConfig), probeLine("源站 process", net.origin?.process));
    } else lines.push(`源站 ${state(net.origin)}`);
    if (typeof net.emergencyAllowed === "boolean") lines.push(`满足紧急处置条件：${net.emergencyAllowed ? "是" : "否"}`);
  }
  if (checks?.backup) {
    const flags = [...backupFlags].filter(([k]) => checks.backup[k] === true).map(([, label]) => label);
    lines.push(["备份", state(checks.backup), ...flags].join(" "));
  }
  for (const [key, label] of [["business", "模型调用"], ["moderation", "内容审核"], ["compaction", "上下文压缩"]]) {
    const stats = checks?.llm?.data?.[key];
    if (stats) lines.push(`${label} 成功 ${number(stats.success)}，失败 ${number(stats.failure ?? stats.failed)}，超时 ${number(stats.timeout)}`);
  }
  return lines;
}

function summary(checks) {
  const problems = [];
  for (const [key, label] of [["appConfig", "公网配置"], ["process", "公网健康检查"], ["sql", "SQL"], ["backup", "备份"]]) {
    const probe = checks?.[key];
    if (probe?.status === "down") problems.push(label + (reasons.get(probe.reason) ??
      (Number.isInteger(probe.httpStatus) ? ` HTTP ${probe.httpStatus}` : "异常")));
  }
  if (checks?.network?.data?.origin?.status === "ok" && problems.length) problems.push("源站正常");
  return problems.join("，") || "请查看下方采样";
}

async function samples(incidents, item) {
  const latest = incidents.latestSamples?.get(item);
  try {
    const dir = join(incidents.stateRoot, item.id, "context");
    const names = (await readdir(dir)).filter(n => n.endsWith(".json")).sort();
    const read = name => name && getJson(join(dir, name), null).catch(() => null);
    const first = names.find(n => n.startsWith(item.openedAt + "-"));
    return [await read(first), latest ?? await read(names.at(-1))];
  } catch {
    return [null, latest];
  }
}

export async function emailEvidence(incidents, item, phase, now) {
  const [opening, latest] = await samples(incidents, item);
  const initial = opening ?? (phase === "opened" ? latest : null);
  const end = phase === "opened" ? now : item.resolvedAt ?? now;
  const duration = Math.round(Math.max(0, end - item.openedAt) / 1000);
  const lines = [
    `${phases.get(phase) ?? "监控事件"}｜${summary(initial?.checks)}`,
    `北京时间 ${time(item.openedAt)} 至 ${time(end)}（持续 ${duration} 秒）`,
  ];
  function append(label, sample) {
    const rows = details(sample?.checks);
    lines.push("", label, ...(rows.length ? rows : ["采样缺失，请查看本机监控日志。"]));
  }
  append("触发证据", initial);
  if (phase === "resolved") append("恢复证据", latest?.sampledAt === new Date(end).toISOString() ? latest : null);
  else if (latest && latest.sampledAt !== initial?.sampledAt) append("最近证据", latest);
  if (phase !== "resolved" && item.signal === "service") {
    lines.push("", initial?.checks?.network?.data?.origin?.status === "ok"
      ? "建议对比公网与源站的首字节和下载时间，并检查 CDN 节点。"
      : "建议核对源站健康、网关和应用日志，确认故障范围。");
  }
  return [...lines, ""];
}
