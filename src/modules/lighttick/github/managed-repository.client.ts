import { ApplicationError } from "../../../shared/errors.ts";
import { fail } from "../learning/native-learning.validation.ts";

export type ManagedRepositoryProvider = "gitee" | "github";

export interface ManagedRepositoryTarget {
  provider: ManagedRepositoryProvider;
  repository: string;
  branch: string;
  token: string;
}

const shaPattern = /^[a-f0-9]{40}$/;
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export class ManagedRepositoryClient {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async request<T>(
    target: ManagedRepositoryTarget, path: string, body?: object, allowMissing = false,
    parse: (text: string) => T = JSON.parse, raw = false,
  ): Promise<T | null> {
    const github = target.provider === "github";
    const provider = github ? "GitHub" : "Gitee";
    const url = (github ? "https://api.github.com/repos/" : "https://gitee.com/api/v5/repos/") +
      encodePath(target.repository) + path;
    try {
      const response = await this.fetcher(url, {
        method: body ? (github ? "PUT" : "POST") : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
        headers: {
          Authorization: "Bearer " + target.token,
          Accept: github ? (raw ? "application/vnd.github.raw+json" : "application/vnd.github+json") : "application/json",
          ...(github ? { "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "LightTick-Zook" } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (allowMissing && response.status === 404) return null;
        if ([401, 403, 404, 409, 422].includes(response.status))
          fail(422, `${provider} 拒绝了请求。请核对目标仓库、分支规则和令牌权限。`);
        fail(503, `${provider} 暂时无法处理请求。`);
      }
      const reader = response.body?.getReader();
      if (!reader) fail(503, `${provider} 返回了空响应。`);
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 3 * 1024 * 1024) fail(503, `${provider} 响应超出大小限制。`);
          chunks.push(chunk.value);
        }
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      return parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      fail(503, `${provider} 暂时无法连接或返回了无效响应。`);
    }
  }

  async assertPrivate(target: ManagedRepositoryTarget) {
    const repo = await this.request<{ private?: boolean; full_name?: string; visibility?: string }>(target, "");
    if (repo?.private !== true || (target.provider === "github" && repo.visibility !== undefined && repo.visibility !== "private") ||
        typeof repo.full_name !== "string" || repo.full_name.toLowerCase() !== target.repository.toLowerCase())
      fail(422, "请选择对应的私有仓库。");
  }

  async check(target: ManagedRepositoryTarget) {
    await this.assertPrivate(target);
    const branch = await this.request<{ name?: string; commit?: { sha?: string } }>(
      target, "/branches/" + encodeURIComponent(target.branch),
    );
    if (branch?.name !== target.branch || !shaPattern.test(branch.commit?.sha ?? ""))
      fail(422, "分支不可读取，请先创建并初始化该分支。");
  }

  async archive(target: ManagedRepositoryTarget, path: string, payload: string, beforeWrite: () => Promise<void>) {
    const file = "/contents/" + encodePath(path);
    const content = Buffer.from(payload).toString("base64");
    const read = async () => {
      const ref = file + "?ref=" + encodeURIComponent(target.branch);
      if (target.provider === "github") {
        const existing = await this.request(target, ref, undefined, true, text => text, true);
        if (existing === null) return false;
        if (existing !== payload) fail(409, "托管仓库中的同名存档与待写入内容不同。");
        return true;
      }
      const existing = await this.request<{ type?: string; encoding?: string; content?: string }>(
        target, ref, undefined, true,
      );
      if (!existing) return false;
      if (existing.type !== "file" || existing.encoding !== "base64" ||
          typeof existing.content !== "string" || existing.content.replace(/\s/g, "") !== content)
        fail(409, "托管仓库中的同名存档与待写入内容不同。");
      return true;
    };
    await this.assertPrivate(target);
    if (await read()) return;
    await beforeWrite();
    try {
      const result = await this.request<{ commit?: { sha?: string } }>(target, file, {
        branch: target.branch,
        content,
        message: "LightTick: archive content",
      });
      if (!shaPattern.test(result?.commit?.sha ?? "")) fail(503, "托管仓库返回了无效的提交回执。");
    } catch (error) {
      // The write may have completed before the response was lost, or another request may have created it.
      if (!await read().catch(() => false)) throw error;
    }
  }
}
