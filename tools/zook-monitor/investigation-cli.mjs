import { createInterface } from "node:readline";
import { commands, runInvestigationCli } from "./investigation-client.mjs";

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

const tools = process.argv.includes("--read-only") ? [tool] : [tool, writeTool];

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
  else if (method === "tools/list") response.result = { tools };
  else if (method === "tools/call" && tools.some(entry => entry.name === params?.name)) {
    try {
      const args = params.arguments ?? {};
      if (params.name === writeTool.name) {
        if (!writeTool.inputSchema.properties.method.enum.includes(args.method)) throw new Error("Expected a write method");
        args.command = "api call";
      } else if (args.command === "api call" && !["GET", "HEAD"].includes(args.method)) {
        throw new Error("Read-only tool. Use zook_cli_write for authorized writes.");
      }
      const text = await runInvestigationCli(args);
      response.result = { content: [{ type: "text", text }] };
    } catch (error) {
      response.result = { isError: true, content: [{ type: "text", text: error.message }] };
    }
  } else response.error = { code: -32601, message: "Unknown method" };
  console.log(JSON.stringify(response));
}
