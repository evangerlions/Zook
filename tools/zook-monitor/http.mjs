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
    if (!/^\b(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host ?? "") || req.method !== "GET") {
      return reply(res, 403, { error: "Forbidden" });
    }
    try {
      const { pathname } = new URL(req.url, "http://localhost");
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
