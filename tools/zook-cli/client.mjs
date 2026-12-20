const ops = "/api/v1/ops";
const admin = "/api/v1/admin";

export class ApiError extends Error {
  constructor(status, code) {
    super(`Zook request returned HTTP ${status}${code ? ` (${code})` : ""}`);
    this.status = status;
    this.code = code;
  }
}

export function serverOrigin(value) {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:"))
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Use an HTTPS origin or a loopback HTTP origin.");
  }
  return url.origin;
}

export function apiUrl(origin, path) {
  if (!path.startsWith("/") || path.includes("\\") || /[%]2f|[%]5c/i.test(path.split("?")[0])) {
    throw new Error("Use a relative Admin or Operations API path.");
  }
  const url = new URL(path, origin);
  if (url.origin !== origin || url.hash || ![admin, ops].some(prefix => url.pathname.startsWith(prefix + "/"))) {
    throw new Error("Use a relative Admin or Operations API path.");
  }
  return url;
}

export class ZookClient {
  constructor({ origin, vault, transport = fetch, milliseconds = 10_000, now = Date.now }) {
    this.origin = serverOrigin(origin);
    this.vault = vault;
    this.transport = transport;
    this.milliseconds = milliseconds;
    this.now = now;
  }

  async request(method, path, { token, cookie, body, allowUnavailable = false } = {}) {
    const headers = { Accept: "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers["content-type"] = "application/json";
    const response = await this.transport(apiUrl(this.origin, path), {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(this.milliseconds),
    });
    if (response.status === 204) return { response, data: null };
    const type = response.headers.get("content-type") ?? "";
    if (response.ok && !type.includes("json")) {
      return { response, data: { contentType: type, base64: Buffer.from(await response.arrayBuffer()).toString("base64") } };
    }
    const document = await response.json().catch(() => null);
    const code = document?.error?.code ?? document?.code;
    const safeCode = typeof code === "string" && /^[A-Z_0-9]+$/.test(code) ? code : undefined;
    if (!response.ok && !(allowUnavailable && response.status === 503 && document?.data?.status === "unavailable")) {
      throw new ApiError(response.status, safeCode);
    }
    return { response, data: document && Object.hasOwn(document, "data") ? document.data : document };
  }

  async login(role, { username, password }) {
    if (!["operator", "monitor", "feedback"].includes(role) || typeof username !== "string" || typeof password !== "string") {
      throw new Error("Provide username and password as JSON on stdin.");
    }
    return this.vault.exclusive(async () => {
      const saved = await this.vault.read();
      if (this.describe(saved).authenticated) throw new Error("Revoke the existing profile session before signing in again.");
      const { response } = await this.request("POST", admin + "/auth/login", { body: { username, password } });
      const cookie = response.headers.get("set-cookie")?.match(/(?:^|,\s*)(adminSession=[^;,\s]+)/)?.[1];
      if (!cookie) throw new Error("Zook did not issue an Admin session.");
      try {
        const { data } = await this.request("POST", ops + "/sessions", { cookie, body: { role } });
        await this.vault.write(data);
        return this.describe(data);
      } finally {
        await this.request("POST", admin + "/auth/logout", { cookie }).catch(() => {});
      }
    });
  }

  describe(data) {
    if (!data) return { authenticated: false };
    const { sessionId, role, accessExpiresAt, refreshExpiresAt } = data;
    return { authenticated: Date.parse(refreshExpiresAt) > this.now(), sessionId, role, accessExpiresAt, refreshExpiresAt };
  }

  async token(rejected) {
    return this.vault.exclusive(async () => {
      const saved = await this.vault.read();
      if (!saved) throw new Error("Sign in to Zook first.");
      if (Date.parse(saved.accessExpiresAt) > this.now() + 30_000 && saved.accessToken !== rejected) {
        return saved.accessToken;
      }
      const { data } = await this.request("POST", ops + "/sessions/refresh", { body: { refreshToken: saved.refreshToken } });
      await this.vault.write(data);
      return data.accessToken;
    });
  }

  async call(method, path, { body, verification, allowUnavailable } = {}) {
    apiUrl(this.origin, path);
    const token = await this.token();
    if (verification) {
      const { operation, code } = verification;
      if (typeof operation !== "string" || typeof code !== "string") throw new Error("Supply the existing verification operation and code as strings.");
      try {
        await this.request("POST", admin + "/sensitive-operations/request-code", { token, body: { operation } });
      } catch (error) {
        if (error.status !== 429 || error.code !== "ADMIN_SENSITIVE_RATE_LIMITED") throw error;
      }
      await this.request("POST", admin + "/sensitive-operations/verify", { token, body: { operation, code } });
    }
    const options = { token, body, allowUnavailable };
    try {
      return (await this.request(method, path, options)).data;
    } catch (error) {
      if (!["GET", "HEAD"].includes(method) || error.status !== 401) throw error;
      return (await this.request(method, path, { ...options, token: await this.token(token) })).data;
    }
  }

  async revoke() {
    let token;
    try { token = await this.token(); }
    catch (error) { if (error.status !== 401) throw error; }
    return this.vault.exclusive(async () => {
      const current = await this.vault.read();
      if (!current) return { revoked: true };
      if (token && current.accessToken !== token) throw new Error("Session changed. Run logout again.");
      if (!token && this.describe(current).authenticated && Date.parse(current.accessExpiresAt) > this.now() + 30_000) {
        throw new Error("Session changed. Run logout again.");
      }
      if (token) {
        try { await this.request("DELETE", ops + "/sessions/current", { token }); }
        catch (error) { if (error.status !== 401) throw error; }
      }
      await this.vault.clear();
      return { revoked: true };
    });
  }
}
