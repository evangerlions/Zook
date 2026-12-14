import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the read-only investigation tool rejects write calls before running the CLI", () => {
  const bridge = fileURLToPath(new URL("./investigation-cli.mjs", import.meta.url));
  const requests = [
    { method: "tools/list" },
    ...["POST", "PUT", "PATCH", "DELETE"].map(method => ({
      method: "tools/call", params: { name: "zook_cli", arguments: {
        command: "api call", method, path: "/api/v1/admin/example",
      } },
    })),
  ];
  const input = requests.map((request, id) => JSON.stringify({ jsonrpc: "2.0", id, ...request })).join("\n");
  const output = execFileSync(process.execPath, [bridge], { input, encoding: "utf8" });
  const [list, ...calls] = output.trim().split("\n").map(line => JSON.parse(line).result);
  assert.deepEqual(list.tools.map(tool => [tool.name, tool.annotations.readOnlyHint]),
    [["zook_cli", true], ["zook_cli_write", false]]);
  assert.equal(calls.length, 4);
  for (const result of calls) {
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Read-only tool/);
  }
});

test("feedback investigations neither advertise nor dispatch the write tool", () => {
  const bridge = fileURLToPath(new URL("./investigation-cli.mjs", import.meta.url));
  const input = [
    { id: 1, method: "tools/list" },
    { id: 2, method: "tools/call", params: { name: "zook_cli_write", arguments: {} } },
  ].map(request => JSON.stringify(request)).join("\n");
  const output = execFileSync(process.execPath, [bridge, "--read-only"], { input, encoding: "utf8" });
  const [list, call] = output.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(list.result.tools.map(tool => tool.name), ["zook_cli"]);
  assert.equal(call.error.code, -32601);
});
