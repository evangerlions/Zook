#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ZookClient, serverOrigin } from "./client.mjs";
import { FileVault } from "./file-vault.mjs";

async function jsonInput() {
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

const help = `zook-cli [--origin HTTPS_URL] [--profile NAME]
  auth login --role operator|monitor|feedback   (JSON username/password on stdin)
  --profile ops uses the feedback role (monitor reads plus AINovel feedback).
  auth status | logout
  api list [filter] | describe METHOD PATH
  api call METHOD PATH [--json | --verify]
  sql | feedback | llm
--json reads the request body from stdin. --verify reads {body, verification:{operation,code}} from stdin.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true, options: {
      origin: { type: "string", default: process.env.ZOOK_ORIGIN ?? "https://app.youwoai.net" },
      profile: { type: "string", default: process.env.ZOOK_PROFILE ?? "operator" },
      role: { type: "string" }, json: { type: "boolean" },
      verify: { type: "boolean" }, help: { type: "boolean" },
    },
  });
  const [group, action, method, path] = positionals;
  if (values.help || !group) return console.log(help);
  if (group === "api" && ["list", "describe"].includes(action)) {
    const entries = JSON.parse(await readFile(new URL("./catalog.json", import.meta.url), "utf8"));
    return action === "list" ? entries.filter(entry => !method || entry.path.includes(method))
      : entries.filter(entry => entry.method === method?.toUpperCase() && entry.path === path);
  }
  const origin = serverOrigin(values.origin);
  const directory = process.env.ZOOK_CLI_STATE ?? join(homedir(), ".zook", "cli");
  const expectedRole = values.profile === "ops" ? "feedback" : undefined;
  const role = values.role ?? expectedRole ?? "operator";
  if (expectedRole && role !== expectedRole) throw new Error("The ops profile requires the feedback role.");
  if (role === "feedback" && !expectedRole) throw new Error("Use --profile ops for the feedback role.");
  const vault = new FileVault({ origin, name: values.profile, directory, expectedRole });
  const cli = new ZookClient({ origin, vault });
  if (group === "auth" && action === "login") return cli.login(role, await jsonInput());
  if (group === "auth" && action === "status") return cli.describe(await vault.read());
  if (group === "auth" && action === "logout") return cli.revoke();
  if (["sql", "feedback", "llm"].includes(group) && !action) return cli.call("GET", `/api/v1/ops/${group}`, { allowUnavailable: group === "sql" });
  if (group === "api" && action === "call" && /^(GET|HEAD|POST|PUT|PATCH|DELETE)$/i.test(method ?? "") && path) {
    const options = values.verify ? await jsonInput() : values.json ? { body: await jsonInput() } : {};
    return cli.call(method.toUpperCase(), path, options);
  }
  throw new Error("Unknown command. Run zook-cli --help.");
}

main().then(result => {
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
}).catch(error => {
  console.error(JSON.stringify({ error: error instanceof SyntaxError ? "Invalid JSON." : error.message, ...(error.status && { status: error.status }) }));
  process.exitCode = 1;
});
