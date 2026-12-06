import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { collectAdminWeb } from "./admin-web-catalog.mjs";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const entries = new Map();
const normalized = path => path.replace(/\{[^{}]+\}/g, "{}");
function add(method, path, source, description) {
  const key = `${method} ${normalized(path)}`;
  if (!entries.has(key)) entries.set(key, { method, path, source, ...(description && { description }) });
}

const markdown = readFileSync(repo + "docs/admin-api-spec.md", "utf8");
const opsMarkdown = readFileSync(repo + "docs/ops-api-spec.md", "utf8");
for (const [, method, path, description] of (markdown + "\n" + opsMarkdown).matchAll(/\|\s*`?(GET|POST|PUT|DELETE|PATCH|HEAD)`?\s*\|\s*`(\/api\/v1\/(?:admin|ops)\/[^\x60]+)`\s*\|\s*([^|\n]*)/g)) {
  add(method, path, "admin-api-spec", description.trim());
}

for (const [, method, path] of markdown.matchAll(/`(GET|POST|PUT|DELETE|PATCH|HEAD) (\/api\/v1\/admin\/[^\x60\s]+)`/g)) {
  add(method, path, "admin-api-spec");
}
for (const [, method, path] of markdown.matchAll(/\|\s*(GET|POST|PUT|DELETE|PATCH|HEAD)\s*\|\s*`(\/\{id\}\/login\/[^\x60]+)`/g)) {
  add(method, "/api/v1/admin/billing-accounts" + path, "admin-api-spec");
}
collectAdminWeb(repo, add);
for (const file of readdirSync(repo + "src/app").filter(name => name.endsWith(".ts"))) {
  const lines = readFileSync(repo + "src/app/" + file, "utf8").split("\n");
  const paths = new Map();
  for (const line of lines) {
    const def = /const (\w+) = (?:request\.)?path\.match\(\/\^(.+)\$\//.exec(line);
    if (def) {
      let index = 0;
      const path = def[2].replaceAll("\\/", "/").replace(/\(\[\^\/\]\+\)/g, () => `{param${++index}}`);
      if (/^\/api\/v1\/admin\/[\w{}./-]+$/.test(path)) paths.set(def[1], path);
    }
  }
  for (const line of lines) {
    const literal = /(?:request\.)?method === "(GET|POST|PUT|DELETE|PATCH|HEAD)"\s*&&\s*(?:request\.)?path === "(\/api\/v1\/admin\/[^"]+)"/.exec(line);
    const dynamic = /(?:request\.)?method === "(GET|POST|PUT|DELETE|PATCH|HEAD)"\s*&&\s*(\w+)/.exec(line);
    if (literal) add(literal[1], literal[2], file);
    if (dynamic && paths.has(dynamic[2])) {
      const path = paths.get(dynamic[2]);
      add(dynamic[1], path, file);
    }
  }
}
const output = JSON.stringify([...entries.values()].sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method)), null, 2) + "\n";
const file = new URL("./catalog.json", import.meta.url);
if (process.argv.includes("--check")) {
  if (readFileSync(file, "utf8") !== output) throw new Error("Run node tools/zook-cli/generate-catalog.mjs");
} else writeFileSync(file, output);
