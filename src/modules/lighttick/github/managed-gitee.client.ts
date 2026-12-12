import { ApplicationError } from "../../../shared/errors.ts";
import { fail } from "../learning/native-learning.validation.ts";

export interface GiteeTarget {
  repository: string;
  branch: string;
  token: string;
}

const shaPattern = /^[a-f0-9]{40}$/;
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export class ManagedGiteeClient {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async request<T>(target: GiteeTarget, path: string, body?: object, allowMissing = false): Promise<T | null> {
    const url = "https://gitee.com/api/v5/repos/" + encodePath(target.repository) + path;
    try {
      const response = await this.fetcher(url, {
        method: body ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
        headers: {
          Authorization: "Bearer " + target.token,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (allowMissing && response.status === 404) return null;
        if ([401, 403, 404, 409, 422].includes(response.status))
          fail(422, "Gitee 拒绝了请求。请核对目标仓库、分支规则和令牌权限。");
        fail(503, "Gitee 暂时无法处理请求。");
      }
      const reader = response.body?.getReader();
      if (!reader) fail(503, "Gitee 返回了空响应。");
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 2 * 1024 * 1024) fail(503, "Gitee 响应超出大小限制。");
          chunks.push(chunk.value);
        }
      } finally {
        void reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      fail(503, "Gitee 暂时无法连接或返回了无效响应。");
    }
  }

  async assertPrivate(target: GiteeTarget) {
    const repo = await this.request<{ private?: boolean; full_name?: string }>(target, "");
    if (repo?.private !== true || typeof repo.full_name !== "string" || repo.full_name.toLowerCase() !== target.repository.toLowerCase())
      fail(422, "请选择对应的 Gitee 私有仓库。");
  }

  async check(target: GiteeTarget) {
    await this.assertPrivate(target);
    const branch = await this.request<{ name?: string; commit?: { sha?: string } }>(
      target, "/branches/" + encodeURIComponent(target.branch),
    );
    if (branch?.name !== target.branch || !shaPattern.test(branch.commit?.sha ?? ""))
      fail(422, "Gitee 分支不可读取，请先创建并初始化该分支。");
  }

  async archive(target: GiteeTarget, path: string, markdown: string, beforeWrite: () => Promise<void>) {
    const file = "/contents/" + encodePath(path);
    const content = Buffer.from(markdown).toString("base64");
    const read = async () => {
      const existing = await this.request<{ type?: string; encoding?: string; content?: string }>(
        target, file + "?ref=" + encodeURIComponent(target.branch), undefined, true,
      );
      if (!existing) return false;
      if (existing.type !== "file" || existing.encoding !== "base64" ||
          typeof existing.content !== "string" || existing.content.replace(/\s/g, "") !== content)
        fail(409, "托管仓库中的同名存档与课程内容不同。");
      return true;
    };
    await this.assertPrivate(target);
    if (await read()) return;
    await beforeWrite();
    try {
      const result = await this.request<{ commit?: { sha?: string } }>(target, file, {
        branch: target.branch,
        content,
        message: "LightTick: archive course",
      });
      if (!shaPattern.test(result?.commit?.sha ?? "")) fail(503, "Gitee 返回了无效的提交回执。");
    } catch (error) {
      // The write may have completed before the response was lost, or another request may have created it.
      if (!await read().catch(() => false)) throw error;
    }
  }
}
