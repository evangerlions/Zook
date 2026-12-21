import type { ConfigRevisionMeta, ConfigRevisionRecord } from "../../shared/types.ts";
import { KVManager } from "./kv-manager.ts";

interface ConfigRevisionIndexPayload {
  version: 1;
  latestRevision: number;
  versions: ConfigRevisionMeta[];
}

interface ConfigRevisionManagerOptions<T> {
  scope: string;
  contentKey?: string;
  descKey?: string;
  serialize?: (value: T) => T;
}

const INDEX_KEY = "index";

export class ConfigRevisionManager<T = string> {
  private readonly scope: string;
  private readonly contentKey: string;
  private readonly descKey: string;
  private readonly serialize: (value: T) => T;

  constructor(
    private readonly kvManager: KVManager,
    options: ConfigRevisionManagerOptions<T>,
  ) {
    this.scope = options.scope.trim();
    this.contentKey = options.contentKey?.trim() || "revision";
    this.descKey = options.descKey?.trim() || "restore";
    this.serialize = options.serialize ?? ((value) => value);

    if (!this.scope) {
      throw new Error("ConfigRevisionManager requires a non-empty scope.");
    }
  }

  async getLatest(): Promise<ConfigRevisionRecord<T> | undefined> {
    const index = await this.getIndex();
    if (!index?.latestRevision) {
      return undefined;
    }

    return this.getVersion(index.latestRevision);
  }

  async getVersion(revision: number): Promise<ConfigRevisionRecord<T> | undefined> {
    if (!Number.isInteger(revision) || revision <= 0) {
      return undefined;
    }

    return this.kvManager.getJson<ConfigRevisionRecord<T>>(this.scope, this.buildRevisionKey(revision));
  }

  async listVersions(): Promise<ConfigRevisionMeta[]> {
    const index = await this.getIndex();
    return index?.versions ? [...index.versions] : [];
  }

  async getVersionCount(): Promise<number> {
    return (await this.listVersions()).length;
  }

  async update(content: T, desc = ""): Promise<ConfigRevisionRecord<T>> {
    return this.publish(content, desc);
  }

  private async publish(content: T, desc: string, initial?: { createdAt?: string }): Promise<ConfigRevisionRecord<T>> {
    // Atomically append the revision and move its index, including lazy initialization on reads.
    for (;;) {
      const raw = await this.kvManager.getString(this.scope, INDEX_KEY);
      const index: ConfigRevisionIndexPayload = raw ? JSON.parse(raw) : this.createEmptyIndex();
      if (initial && index.latestRevision) {
        const latest = await this.getVersion(index.latestRevision);
        if (latest) return latest;
        throw new Error("Missing indexed configuration revision");
      }
      const revision = index.latestRevision + 1;
      const meta = { revision, desc: desc.trim(), createdAt: initial?.createdAt ?? new Date().toISOString() };
      const record = { ...meta, content: this.serialize(content) };
      const next = { version: 1, latestRevision: revision, versions: [...index.versions, meta] };
      if (await this.kvManager.applyAtomic(this.scope, {
        compare: [{ key: INDEX_KEY, value: raw ?? null }],
        set: [
          { key: this.buildRevisionKey(revision), value: JSON.stringify(record) },
          { key: INDEX_KEY, value: JSON.stringify(next) },
        ],
      })) return record;
    }
  }

  async restore(revision: number, desc?: string): Promise<ConfigRevisionRecord<T>> {
    const target = await this.getVersion(revision);
    if (!target) {
      throw new Error(`Config revision ${revision} was not found.`);
    }

    return this.update(target.content, desc ?? `${this.descKey}:${revision}`);
  }

  async ensureInitial(content: T, desc = "", createdAt?: string): Promise<ConfigRevisionRecord<T>> {
    return this.publish(content, desc, { createdAt });
  }

  async clear(): Promise<void> {
    const versions = await this.listVersions();
    await Promise.all(
      [
        this.kvManager.delete(this.scope, INDEX_KEY),
        ...versions.map((item) => this.kvManager.delete(this.scope, this.buildRevisionKey(item.revision))),
      ],
    );
  }

  private async getIndex(): Promise<ConfigRevisionIndexPayload | undefined> {
    const index = await this.kvManager.getJson<ConfigRevisionIndexPayload>(this.scope, INDEX_KEY);
    if (!index) {
      return undefined;
    }

    if (index.version !== 1 || !Array.isArray(index.versions)) {
      return undefined;
    }

    return index;
  }

  private createEmptyIndex(): ConfigRevisionIndexPayload {
    return {
      version: 1,
      latestRevision: 0,
      versions: [],
    };
  }

  private buildRevisionKey(revision: number): string {
    return `${this.contentKey}:${revision}`;
  }
}
