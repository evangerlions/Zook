import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../zook-cli/cli.mjs", import.meta.url));
const login = join(homedir(), ".codex/skills/zook-operations/scripts/investigation-login.py");
const commands = ["sql", "feedback", "llm", "api list", "api describe", "api call"];
const tool = {
  name: "zook_cli",
  description: "Read Zook online. Automatically sign in. Use api list with filter, then api describe or api call with GET or HEAD and path.",
  annotations: { readOnlyHint: true },
  inputSchema: { type: "object", required: ["command"], additionalProperties: false, properties: {
    command: { type: "string", enum: commands },
    filter: { type: "string" },
    method: { type: "string", enum: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] },
    path: { type: "string" }, body: { type: "object" },
  } },
};
const writeTool = {
  name: "zook_cli_write",
  description: "Perform an authorized Zook Admin write.",
  annotations: { readOnlyHint: false, destructiveHint: true },
  inputSchema: { type: "object", required: ["method", "path"], additionalProperties: false, properties: {
    method: { type: "string", enum: ["POST", "PUT", "PATCH", "DELETE"] },
    path: { type: "string" }, body: { type: "object" },
  } },
};

function run(executable, args, body) {
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { timeout: 45000, maxBuffer: 4_000_000 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      let failure;
      try { failure = JSON.parse(stderr); } catch {}
      const status = failure?.status;
      const problem = new Error(Number.isInteger(status) ? "Zook HTTP " + status : "Zook CLI failed. Check login, session file permissions and connectivity.");
      problem.needsLogin = status === 401 || failure?.error === "Sign in to Zook first.";
      reject(problem);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function execute({ command, filter, method, path, body }) {
  if (!commands.includes(command)) throw new Error("Unknown command");
  if (method === "GET" && typeof path === "string" && /^\/api\/v1\/ops\/(sql|feedback|llm)$/.test(path)) {
    if (command === "api describe") return run(process.execPath, [cli, "api", "describe", method, path]);
    if (command === "api call") command = path.split("/").pop();
  }
  const args = command.split(" ");
  if (command === "api list") {
    if (filter !== undefined) {
      if (typeof filter !== "string" || filter.startsWith("-")) throw new Error("Invalid filter");
      args.push(filter);
    }
    return run(process.execPath, [cli, ...args]);
  }
  if (command.startsWith("api ")) {
    if (!tool.inputSchema.properties.method.enum.includes(method) || typeof path !== "string" ||
        !path.startsWith("/api/v1/admin/") || path.includes("..") || /[\\%]/.test(path.split("?")[0])) {
      throw new Error("Specify an Admin method and path");
    }
    args.push(method, path);
    if (command === "api describe") return run(process.execPath, [cli, ...args]);
    if (path.startsWith("/api/v1/admin/metrics/")) {
      throw new Error("Metrics requires an app user session with metrics:read permission.");
    }
    if (path.startsWith("/api/v1/admin/auth/")) throw new Error("The CLI manages its own sessions.");
    if (body !== undefined) args.push("--json");
  }
  const profile = command === "api call" ? "investigation-operator" : "investigation-read";
  const call = () => run(process.execPath, [cli, "--origin", "https://app.youwoai.net", "--profile", profile, ...args], body);
  const ensureLogin = () => run("/usr/bin/python3", [login, profile]);
  if (command === "api call" && !["GET", "HEAD"].includes(method)) {
    await ensureLogin();
    return call();
  }
  try { return await call(); }
  catch (error) {
    if (!error.needsLogin) throw error;
    await ensureLogin();
    return call();
  }
}

// MCP stdio uses one JSON-RPC message per line. Never forward child stderr or login output.
for await (const line of createInterface({ input: process.stdin })) {
  let request;
  try { request = JSON.parse(line); } catch { continue; }
  const { id, method, params } = request;
  if (id === undefined) continue;
  const response = { jsonrpc: "2.0", id };
  if (method === "initialize") {
    response.result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "zook-cli", version: "1" } };
  } else if (method === "ping") response.result = {};
  else if (method === "tools/list") response.result = { tools: [tool, writeTool] };
  else if (method === "tools/call" && [tool.name, writeTool.name].includes(params?.name)) {
    try {
      const args = params.arguments ?? {};
      if (params.name === writeTool.name) {
        if (!writeTool.inputSchema.properties.method.enum.includes(args.method)) throw new Error("Expected a write method");
        args.command = "api call";
      } else if (args.command === "api call" && !["GET", "HEAD"].includes(args.method)) {
        throw new Error("Read-only tool. Use zook_cli_write for authorized writes.");
      }
      const text = await execute(args);
      response.result = { content: [{ type: "text", text }] };
    } catch (error) {
      response.result = { isError: true, content: [{ type: "text", text: error.message }] };
    }
  } else response.error = { code: -32601, message: "Unknown method" };
  console.log(JSON.stringify(response));
}
