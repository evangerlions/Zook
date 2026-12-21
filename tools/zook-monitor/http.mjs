import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";

const types = {
  ".html": "text/html", ".js": "application/javascript", ".json": "application/json", ".css": "text/css",
  ".wasm": "application/wasm", ".png": "image/png", ".ttf": "font/ttf", ".otf": "font/otf", ".bin": "application/octet-stream",
};

export function dashboard({ monitor, incidents, assets, readiness }) {
  const reply = (res, status, data) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
  return createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    if (!/^\b(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host ?? "")) {
      return reply(res, 403, { error: "Forbidden" });
    }
    try {
      const { pathname } = new URL(req.url, "http://localhost");
      if (req.method === "POST" && pathname === "/monitor/incident/resolve") {
        return await resolveFeedback(req, res, incidents, reply);
      }
      if (req.method !== "GET") return reply(res, 403, { error: "Forbidden" });
      if (pathname === "/monitor/network") {
        const since = Date.now() - 1800000;
        return reply(res, 200, { samples: (monitor.network?.history ?? []).filter(item => item.sampledAt > since) });
      }
      if (pathname === "/monitor/status") return reply(res, 200, { ...monitor.snapshot(), automation: readiness() });
      if (pathname === "/monitor/incident") {
        const id = new URL(req.url, "http://localhost").searchParams.get("id");
        const detail = await incidents.detail(id);
        return reply(res, detail ? 200 : 404, detail ?? { error: "Incident not found" });
      }
      if (pathname.startsWith("/monitor/")) return reply(res, 404, { error: "Not found" });
      const file = resolve(assets, "." + (pathname === "/" ? "/index.html" : decodeURIComponent(pathname)));
      if (!file.startsWith(resolve(assets) + sep)) return reply(res, 404, { error: "Not found" });
      const body = await readFile(file);
      return res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body);
    } catch (error) {
      const status = error.code === "ENOENT" ? 404 : 500;
      return reply(res, status, { error: status === 404 ? "Not found" : "Dashboard request failed" });
    }
  });
}

async function resolveFeedback(req, res, incidents, reply) {
  const origin = req.headers.origin;
  if (req.socket.remoteAddress !== "127.0.0.1" || (origin && origin !== `http://${req.headers.host}`)) {
    return reply(res, 403, { error: "Forbidden" });
  }
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return reply(res, 415, { error: "Expected application/json" });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) {
      req.resume();
      return reply(res, 413, { error: "Request too large" });
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return reply(res, 400, { error: "Invalid JSON" });
  }
  if (typeof body?.id !== "string" || !body.id.trim() ||
      typeof body.by !== "string" || !/^[a-zA-Z0-9_.-]{1,64}$/.test(body.by)) {
    return reply(res, 400, { error: "Expected incident id and resolver by" });
  }
  try {
    const result = await incidents.resolveFeedback(body.id, body.by);
    if (!result) return reply(res, 404, { error: "Incident not found" });
    return reply(res, 200, result);
  } catch (error) {
    if (error.code === "NOT_FEEDBACK") return reply(res, 409, { error: error.message });
    throw error;
  }
}
