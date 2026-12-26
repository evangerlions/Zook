import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// Keep this command fixed. No incident content, URLs or local secrets enter the remote shell.
// Only return measurements, never the public configuration or SSH diagnostics.
const command = `/usr/bin/python3 -I -B - <<'PY'
import concurrent.futures, http.client, json, time

def probe(name, path):
    start = time.monotonic()
    client = http.client.HTTPConnection("127.0.0.1", 3100, timeout=1.5)
    result = {}
    try:
        headers = {"Host": "app.youwoai.net", "Accept": "application/json"}
        if name == "appConfig":
            headers["X-App-Version"] = "2.0.0"
        client.request("GET", path, headers=headers)
        response = client.getresponse()
        result["httpStatus"] = response.status
        if response.status != 200:
            result.update(status="down", reason="http")
        else:
            body = json.load(response)
            data = body.get("data", body) if isinstance(body, dict) else None
            valid = isinstance(data, dict) and (
                data.get("status") in ("healthy", "ok") if name == "process"
                else isinstance(data.get("config"), dict))
            if valid:
                result.update(status="ok")
            else:
                result.update(status="down", reason="invalid_response")
    except ValueError:
        result.update(status="down", reason="invalid_response")
    except ConnectionRefusedError:
        result.update(status="down", reason="connection_refused")
    except TimeoutError:
        result.update(status="unknown", reason="origin_timeout")
    except (OSError, http.client.HTTPException):
        result.update(status="unknown", reason="origin_unreachable")
    finally:
        client.close()
    result["ms"] = round((time.monotonic() - start) * 1000)
    return result

with concurrent.futures.ThreadPoolExecutor(2) as pool:
    health = pool.submit(probe, "process", "/api/health")
    config = pool.submit(probe, "appConfig", "/api/v1/ai_novel/public/config")
    print(json.dumps({"process": health.result(), "appConfig": config.result()}))
PY`;

function validate(check) {
  if (!Number.isSafeInteger(check?.ms) || check.ms < 0) return null;
  const { ms, status, httpStatus, reason } = check;
  if (httpStatus !== undefined &&
      (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599)) return null;
  if (status === "ok" && httpStatus === 200 && reason === undefined) return { status, httpStatus, ms };
  if (status === "down" && (
    (reason === "http" && httpStatus !== undefined && httpStatus !== 200) ||
    (reason === "invalid_response" && httpStatus === 200) ||
    (reason === "connection_refused" && httpStatus === undefined)
  )) return { status, ms, reason, httpStatus };
  if (status === "unknown" && ["origin_timeout", "origin_unreachable"].includes(reason)) {
    return { status, ms, reason, httpStatus };
  }
  return null;
}

export async function sampleOrigin({ deadlineMs = 3000, execute = run } = {}) {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  let output;
  try {
    output = await execute("/usr/bin/ssh", [
      "-nT", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
      "-o", "UpdateHostKeys=no", "-o", "ClearAllForwardings=yes",
      "-o", "ForwardAgent=no", "-o", "ConnectTimeout=2", "-o", "ConnectionAttempts=1",
      "u43", command,
    ], { timeout: deadlineMs, killSignal: "SIGKILL", maxBuffer: 8192 });
  } catch (error) {
    return { status: "unknown", reason: error.killed ? "ssh_timeout" : "ssh_unavailable", ms: elapsed() };
  }
  const invalid = { status: "unknown", reason: "invalid_origin_sample", ms: elapsed() };
  let data;
  try { data = JSON.parse(output.stdout); } catch { return invalid; }
  const process = validate(data?.process);
  const appConfig = validate(data?.appConfig);
  if (!process || !appConfig) return invalid;
  const statuses = [process.status, appConfig.status];
  const status = statuses.includes("down") ? "down" : statuses.includes("unknown") ? "unknown" : "ok";
  return { status, process, appConfig, ms: elapsed() };
}
