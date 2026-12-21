import { InMemoryCache } from "../infrastructure/cache/redis/in-memory-cache.ts";
import { ApplicationDatabase } from "../infrastructure/database/application-database.ts";
import { ConfigRevisionManager } from "../infrastructure/kv/config-revision-manager.ts";
import { KVManager } from "../infrastructure/kv/kv-manager.ts";
import type { AppConfigRecord, ConfigRevisionMeta, ConfigRevisionRecord } from "../shared/types.ts";
import { randomId } from "../shared/utils.ts";

/**
 * VersionedAppConfigService owns app configuration that requires revision history.
 * Revisions are the canonical source of truth and app_configs is only a derived
 * current-value cache.
 *
 * Config that does not need revision history, such as secrets or other single-value
 * runtime state, should talk to KVManager directly instead of using this service.
 */
export class VersionedAppConfigService {
  private readonly cacheTtlSeconds = 30;

  constructor(
    private readonly database: ApplicationDatabase,
    private readonly cache: InMemoryCache,
    private readonly kvManager: KVManager,
  ) {}

  async getValue(appId: string, configKey: string): Promise<string | undefined> {
    const record = await this.getRecord(appId, configKey);
    return record?.configValue;
  }

  async getRecord(appId: string, configKey: string): Promise<AppConfigRecord | undefined> {
    const latestRevision = await this.getLatestRevision(appId, configKey);
    if (!latestRevision) {
      return await this.readCachedRecord(appId, configKey);
    }

    const directRecord = await this.readCachedRecord(appId, configKey);
    if (
      directRecord &&
      directRecord.configValue === latestRevision.content &&
      directRecord.updatedAt === latestRevision.createdAt
    ) {
      return directRecord;
    }

    // A writer might have published a newer revision since the first read.
    return this.withConfigWrite(appId, configKey, async () => {
      const latest = await this.getRevisionManager(appId, configKey).getLatest();
      if (!latest) return this.readCachedRecord(appId, configKey);
      return this.upsertRecord(appId, configKey, latest.content, latest.createdAt);
    });
  }

  async getUpdatedAt(appId: string, configKey: string): Promise<string | undefined> {
    return (await this.getRecord(appId, configKey))?.updatedAt;
  }

  private async readCachedRecord(appId: string, configKey: string): Promise<AppConfigRecord | undefined> {
    return await this.database.findAppConfig(appId, configKey);
  }

  withConfigWrite<T>(appId: string, configKey: string, work: () => Promise<T>) {
    // App lifecycle and writes share a gate. Common is permanent, so unrelated
    // shared services can publish different settings independently.
    const key = appId === "common" ? JSON.stringify(["config", appId, configKey]) : "app-config:" + appId;
    return this.database.withResourceTransaction([key], work);
  }

  async setValue(
    appId: string,
    configKey: string,
    configValue: string,
    desc = "",
  ): Promise<ConfigRevisionRecord<string>> {
    return this.withConfigWrite(appId, configKey, async () => {
      const revisionManager = this.getRevisionManager(appId, configKey);
      const existing = await this.readCachedRecord(appId, configKey);

      if (existing) {
        await revisionManager.ensureInitial(
          existing.configValue,
          "initial",
          existing.updatedAt,
        );
      }

      const revision = await revisionManager.update(configValue, desc);
      await this.upsertRecord(appId, configKey, configValue, revision.createdAt);
      return revision;
    });
  }

  async restoreValue(
    appId: string,
    configKey: string,
    revision: number,
    desc?: string,
  ): Promise<ConfigRevisionRecord<string>> {
    return this.withConfigWrite(appId, configKey, async () => {
      const revisionManager = this.getRevisionManager(appId, configKey);
      const restored = await revisionManager.restore(revision, desc);
      await this.upsertRecord(appId, configKey, restored.content, restored.createdAt);
      return restored;
    });
  }

  async getLatestRevision(
    appId: string,
    configKey: string,
  ): Promise<ConfigRevisionRecord<string> | undefined> {
    await this.ensureInitialRevision(appId, configKey);
    return this.getRevisionManager(appId, configKey).getLatest();
  }

  async getRevision(
    appId: string,
    configKey: string,
    revision: number,
  ): Promise<ConfigRevisionRecord<string> | undefined> {
    await this.ensureInitialRevision(appId, configKey);
    return this.getRevisionManager(appId, configKey).getVersion(revision);
  }

  async listRevisions(appId: string, configKey: string): Promise<ConfigRevisionMeta[]> {
    await this.ensureInitialRevision(appId, configKey);
    return this.getRevisionManager(appId, configKey).listVersions();
  }

  async getRevisionCount(appId: string, configKey: string): Promise<number> {
    await this.ensureInitialRevision(appId, configKey);
    return this.getRevisionManager(appId, configKey).getVersionCount();
  }

  async deleteByApp(appId: string): Promise<void> {
    const keys = (await this.database.listAppConfigs(appId)).map((item) => item.configKey);

    await this.database.deleteAppConfigsByApp(appId);
    await Promise.all(keys.map((configKey) => this.getRevisionManager(appId, configKey).clear()));
    keys.forEach((configKey) => {
      this.cache.delete(this.buildCacheKey(appId, configKey));
    });
  }

  async getDefaultRoleCode(appId: string): Promise<string> {
    return (await this.getValue(appId, "auth.default_role_code")) ?? "member";
  }

  private buildCacheKey(appId: string, configKey: string): string {
    return `app-config:${appId}:${configKey}`;
  }

  private getRevisionManager(appId: string, configKey: string): ConfigRevisionManager<string> {
    return new ConfigRevisionManager<string>(this.kvManager, {
      scope: `app-config-revision:${appId}:${configKey}`,
    });
  }

  private async ensureInitialRevision(appId: string, configKey: string): Promise<void> {
    const existing = await this.readCachedRecord(appId, configKey);
    if (!existing) {
      return;
    }

    await this.getRevisionManager(appId, configKey).ensureInitial(
      existing.configValue,
      "initial",
      existing.updatedAt,
    );
  }

  private async upsertRecord(appId: string, configKey: string, configValue: string, updatedAt: string): Promise<AppConfigRecord> {
    const existing = await this.readCachedRecord(appId, configKey);
    const persisted = await this.database.upsertAppConfig({
      id: existing?.id ?? randomId("cfg"),
      appId,
      configKey,
      configValue,
      updatedAt,
    });
    this.cache.delete(this.buildCacheKey(appId, configKey));
    return persisted;
  }
}
