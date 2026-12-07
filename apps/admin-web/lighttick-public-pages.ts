import type { IncomingMessage, ServerResponse } from "node:http";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LIGHTTICK_PUBLIC_PAGES } from "../../src/modules/lighttick/lighttick-public-page-paths.ts";

const defaultRoot = fileURLToPath(new URL("../../static/lighttick-public/", import.meta.url));
const pageFiles = new Map<string, string>(
  Object.values(LIGHTTICK_PUBLIC_PAGES).map(({ path, file }) => [path, file]),
);

export async function serveLightTickPublicPage(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  root = defaultRoot,
): Promise<boolean> {
  const path = pathname.replace(/\/$/, "");
  const file = pageFiles.get(path);
  if (!file && path !== "/legal/lighttick" && !path.startsWith("/legal/lighttick/") &&
      !path.startsWith("/support/lighttick/")) return false;

  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");

  if (!file) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("LightTick document not found.");
  } else if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
    response.end("Method not allowed.");
  } else {
    const handle = await open(join(root, file), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null);
    try {
      if (!handle || !(await handle.stat()).isFile()) {
        response.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
        response.end("LightTick document is not available.");
        return true;
      }
      const body = await handle.readFile();
      response.setHeader("Content-Security-Policy",
        "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": body.byteLength });
      response.end(request.method === "HEAD" ? undefined : body);
    } finally {
      await handle?.close();
    }
  }
  return true;
}
