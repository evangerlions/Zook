import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../zook-cli/cli.mjs", import.meta.url));
const login = join(homedir(), ".codex/skills/zook-operations/scripts/investigation-login.py");
export const commands = ["sql", "feedback", "llm", "api list", "api describe", "api call"];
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

export async function runInvestigationCli({ command, filter, method, path, body }) {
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
    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method) || typeof path !== "string" ||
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
