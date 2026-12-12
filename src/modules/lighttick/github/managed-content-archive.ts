import { randomBytes, randomUUID } from "node:crypto";
import { AesGcmPayloadCryptoService, type AesGcmJsonEnvelope } from "../../../services/aes-gcm-payload-crypto.service.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { digest, fail } from "../learning/native-learning.validation.ts";
import type { LightTickRepository } from "../lighttick.repository.ts";
import type { LightTickOwner } from "../lighttick.types.ts";
import type { ManagedRepositorySettings } from "./managed-repository-settings.ts";

type Destination = Pick<Awaited<ReturnType<ManagedRepositorySettings["summary"]>>, "provider" | "repository" | "branch">;
type PublicationKind = "course" | "lesson" | "course-snapshot";
export type ManagedPublication = (owner: LightTickOwner, kind: PublicationKind, source: string, body: unknown) => Promise<void>;

export interface ArchiveEntry extends LightTickOwner {
  id: string;
  source: string;
  destination: string;
  payload: string | null;
  key: AesGcmJsonEnvelope;
}

export interface ClaimedArchive extends Omit<ArchiveEntry, "key" | "source" | "payload"> {
  payload: string;
  attempts: number;
  lease: string;
}

export interface ManagedArchiveStore {
  save(entry: ArchiveEntry): Promise<ArchiveEntry>;
  claim(destination: string, now: string, lease: string, leaseUntil: string, limit: number): Promise<ClaimedArchive[]>;
  delivered(entry: Pick<ArchiveEntry, "appId" | "userId" | "id">): Promise<void>;
  defer(entry: ClaimedArchive, due: string): Promise<void>;
}

export const repositoryDestination = ({ provider, repository, branch }: Destination) =>
  digest([provider, repository?.toLowerCase(), branch]);

export class ManagedContentArchive {
  constructor(
    private readonly repository: LightTickRepository,
    private readonly settings: ManagedRepositorySettings,
    private readonly authorize: (owner: LightTickOwner) => Promise<void> = async () => {},
    private readonly clock = () => new Date(),
  ) {}

  private async usesDefault(owner: LightTickOwner) {
    return (await this.repository.github.get(owner))?.mode !== "custom";
  }

  private async prepare(owner: LightTickOwner, kind: PublicationKind, source: string, body: unknown, destination: string) {
    const id = randomUUID();
    const key = randomBytes(32);
    const crypto = new AesGcmPayloadCryptoService({ resolveKey: keyId => keyId === id ? key : undefined });
    const encrypted = await crypto.encryptJsonEnvelope(Buffer.from(JSON.stringify({ kind, body })), id);
    return this.repository.managedArchives.save({
      ...owner, id, destination, source: digest([kind, source]),
      payload: JSON.stringify(encrypted),
      key: await this.settings.wrapArchiveKey(id, key),
    });
  }

  // Called inside the publication transaction so the archive request commits with the content.
  async enqueue(owner: LightTickOwner, kind: PublicationKind, source: string, body: unknown) {
    if (!await this.usesDefault(owner)) return;
    const summary = await this.settings.summary();
    if (summary.configured) await this.prepare(owner, kind, source, body, repositoryDestination(summary));
  }

  async archiveSnapshot(owner: LightTickOwner, revision: number, markdown: string, check: () => Promise<void>) {
    const target = await this.settings.target(revision);
    const entry = await this.repository.transaction(owner, async () => {
      await check();
      return this.prepare(owner, "course-snapshot", digest(markdown), markdown, repositoryDestination(target));
    });
    if (entry.payload !== null) await this.send(entry, entry.payload, target, check);
  }

  private async send(
    entry: Pick<ArchiveEntry, "appId" | "userId" | "id">, payload: string,
    target: Awaited<ReturnType<ManagedRepositorySettings["target"]>>, beforeWrite: () => Promise<void>,
  ) {
    // The Git host only receives a random path and ciphertext. User deletion removes the wrapped key.
    await this.settings.client.archive(target, "lighttick/content/" + entry.id + ".json", payload, beforeWrite);
    await this.repository.managedArchives.delivered(entry);
  }

  async runBatch() {
    const summary = await this.settings.summary();
    if (!summary.configured) return 0;
    const destination = repositoryDestination(summary);
    const target = await this.settings.target(summary.revision);
    const now = this.clock().getTime();
    const entries = await this.repository.managedArchives.claim(destination, new Date(now).toISOString(),
      randomUUID(), new Date(now + 120_000).toISOString(), 4);
    const results = await Promise.all(entries.map(async entry => {
      const check = async () => {
        await this.authorize(entry);
        const authority = await this.repository.getLearningAuthority(entry);
        if (!authority?.readingEnabled || !await this.usesDefault(entry))
          fail(403, "当前账号已暂停默认课程存档。");
        const current = await this.settings.summary();
        if (!current.configured || current.revision !== summary.revision)
          fail(409, "默认仓库配置已变化。");
      };
      try {
        await check();
        await this.send(entry, entry.payload, target, check);
        return 1;
      } catch (error) {
        const minimum = error instanceof ApplicationError && error.statusCode === 403 ? 300 : 15;
        const delay = Math.min(3600, Math.max(minimum, 15 * 2 ** Math.min(entry.attempts, 8)));
        await this.repository.managedArchives.defer(entry, new Date(this.clock().getTime() + delay * 1000).toISOString());
        return 0;
      }
    }));
    return results.reduce<number>((total, sent) => total + sent, 0);
  }
}
