import type { KVManager } from "../../../infrastructure/kv/kv-manager.ts";
import { AesGcmPayloadCryptoService, type AesGcmJsonEnvelope } from "../../../services/aes-gcm-payload-crypto.service.ts";
import { digest, fail, integer, keys } from "../learning/native-learning.validation.ts";
import { githubFields } from "./github.client.ts";
import { GitHubKeyResolver } from "./github.crypto.ts";
import { ManagedRepositoryClient, type ManagedRepositoryProvider, type ManagedRepositoryTarget } from "./managed-repository.client.ts";

const scope = "lighttick-managed-content-repository";
// Keep the existing KV key so deployed Gitee credentials remain available.
const recordKey = "gitee";
const initial: Summary = { provider: "gitee", revision: 0, repository: null, branch: null, configured: false, updated_at: null };

interface Summary {
  provider: ManagedRepositoryProvider;
  revision: number;
  repository: string | null;
  branch: string | null;
  configured: boolean;
  updated_at: string | null;
}

interface Setting {
  summary: Summary;
  secret: AesGcmJsonEnvelope | null;
  receipts: { key: string; hash: string; result: Summary }[];
}

export class ManagedRepositorySettings {
  private readonly keys: GitHubKeyResolver;
  private readonly crypto: AesGcmPayloadCryptoService;

  constructor(
    private readonly kv: KVManager,
    readonly client = new ManagedRepositoryClient(),
    private readonly clock = () => new Date(),
  ) {
    this.keys = new GitHubKeyResolver(kv);
    this.crypto = new AesGcmPayloadCryptoService(this.keys);
  }

  private async load() {
    const raw = await this.kv.getString(scope, recordKey);
    return { raw, setting: raw ? JSON.parse(raw) as Setting : undefined };
  }

  async summary(): Promise<Summary> {
    const { setting } = await this.load();
    return setting ? { ...initial, ...setting.summary } : initial;
  }

  private async decrypt(setting: Setting): Promise<ManagedRepositoryTarget> {
    if (!setting.secret) fail(409, "平台内容仓库尚未配置。");
    const { plaintext } = await this.crypto.decryptJsonEnvelope({ ...setting.secret });
    const { provider = "gitee", repository, branch, token, revision, purpose } = JSON.parse(plaintext.toString("utf8"));
    if (purpose !== scope || provider !== (setting.summary.provider ?? "gitee") || repository !== setting.summary.repository ||
        branch !== setting.summary.branch || revision !== setting.summary.revision || typeof token !== "string")
      fail(503, "平台内容仓库凭据不可用。");
    return { provider, repository, branch, token };
  }

  async target(revision: number) {
    const { setting } = await this.load();
    if (!setting?.summary.configured || setting.summary.revision !== revision)
      fail(409, "平台内容仓库配置已变化，请刷新后重试。");
    return this.decrypt(setting);
  }

  async wrapArchiveKey(id: string, key: Buffer) {
    return this.crypto.encryptJsonEnvelope(
      Buffer.from(JSON.stringify({ purpose: "lighttick-content-archive", id, key: key.toString("base64") })),
      await this.keys.ensure(),
    );
  }

  async update(body: Record<string, unknown>, key: string, authorize: () => Promise<void>) {
    keys(body, ["base_revision", "provider", "repository", "branch", "token"]);
    const provider = body.provider === undefined ? "gitee" : body.provider;
    if (provider !== "gitee" && provider !== "github") fail(422, "请选择 Gitee 或 GitHub。");
    const base = integer(body.base_revision, 0, 2147483646);
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(key)) fail(422, "缺少有效的配置请求标识。");
    const { raw, setting } = await this.load();
    const hash = digest([key, body]);
    const keyHash = digest(key);
    const receipt = setting?.receipts.find(item => item.key === keyHash);
    if (receipt) {
      if (receipt.hash !== hash) fail(409, "同一配置请求的内容已变化。");
      return { ...initial, ...receipt.result };
    }
    if ((setting?.summary.revision ?? 0) !== base)
      fail(409, "仓库配置已变化，请重新核对。");

    const revision = base + 1;
    const updated_at = this.clock().toISOString();
    let summary: Summary = { ...initial, provider, revision, updated_at };
    let secret: AesGcmJsonEnvelope | null = null;
    if (body.repository !== null || body.branch !== null || body.token !== null) {
      const { repository, branch, token: provided } = githubFields(body, provider);
      let token = provided;
      if (token === null) {
        if (!setting?.summary.configured || (setting.summary.provider ?? "gitee") !== provider ||
            setting.summary.repository !== repository || setting.summary.branch !== branch)
          fail(422, "首次配置或更换仓库与分支时，请填写对应平台的访问令牌。");
        token = (await this.decrypt(setting)).token;
      }
      const target: ManagedRepositoryTarget = { provider, repository, branch, token };
      await this.client.check(target);
      secret = await this.crypto.encryptJsonEnvelope(
        Buffer.from(JSON.stringify({ ...target, revision, purpose: scope })), await this.keys.ensure(),
      );
      summary = { provider, revision, repository, branch, configured: true, updated_at };
    }

    await authorize();
    const next: Setting = {
      summary, secret, receipts: [...(setting?.receipts ?? []), { key: keyHash, hash, result: summary }].slice(-16),
    };
    const changed = await this.kv.applyAtomic(scope, {
      compare: [{ key: recordKey, value: raw ?? null }],
      set: [{ key: recordKey, value: JSON.stringify(next) }],
    });
    if (!changed) fail(409, "仓库配置已被其他请求更新，请核对当前版本。");
    return summary;
  }
}
