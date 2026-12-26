import { PostgresDeletionQueue } from "./ainovel-deletion-queue.ts";
import { forbidden } from "../../../shared/errors.ts";
import { StorageReader, type StorageQuery } from "../../../modules/ai-novel/storage/report.ts";
import { storagePool } from "../../../modules/ai-novel/storage/collector.ts";
import { purgeExpiredBooks } from "../../../modules/ai-novel/sync/trash.ts";
import { syncCommand } from "../../../modules/ai-novel/sync/store.ts";
import { PostgresLlmToolUsageStore } from "./postgres-llm-tool-usage-store.ts";
import {PostgresFilePurgeStore} from "./postgres-file-purge-store.ts";
import type {FilePurgeTask} from "../../files/file-purge.types.ts";
import {PostgresUserStore} from "./postgres-users.ts";
import { PostgresAuthIdentityStore } from "./postgres-auth-identities.ts";
import { PostgresBuddySupportRepository } from "./postgres-buddy-support-repository.ts";
import { PostgresYaoheziHealthStore } from "./postgres-yaohezi-health-store.ts";
import { PostgresYaoheziProfileStore } from "./postgres-yaohezi-profile-store.ts";
import { PostgresRbacStore } from './postgres-rbac.ts';
import { PostgresSleepGuestStore } from "./postgres-sleep-guest.ts";
import { PostgresPersonalSyncRepository } from "./postgres-personal-sync.ts";
import { PostgresFrogSleepAdminStore } from "./postgres-frogsleep-admin.ts";
import { withPostgresNotificationLock } from "./postgres-notification-lock.ts";
import { lockBuddySlots } from "./postgres-buddy-slot-lock.ts";
import { PostgresFocusSessionStore } from "./postgres-focus-session-store.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { PostgresAlipayOrders } from "./postgres-alipay-orders.ts";
import type { AlipayOrder } from "../../../modules/billing/alipay-models.ts";
import type { PoolClient } from "pg";
import { PostgresApplicationPool } from "./postgres-application-pool.ts";
import { PostgresOpsHealth, zookAppPoolName, zookRequestLockKey } from "./postgres-ops-health.ts";
import type {
  AnalyticsEventRecord,
  AiNovelBillingMembershipRecord,
  AiNovelBillingAdminEventFilter,
  AiNovelBillingAdminEventPage,
  AiNovelBillingAdminOrderDetailFilter,
  AiNovelBillingAdminOrderFilter,
  AiNovelBillingTransactionRecord,
  AiNovelBillingWebhookEventRecord,
  AiNovelDailyStatisticsRecord,
  AiNovelStatisticsSnapshotRecord,
  AiOutputReactionRecord,
  AiOutputReportRecord,
  AppConfigRecord,
  AppNameI18n,
  AppRecord,
  AppUserRecord,
  AuditLogRecord,
  ClientLogLineRecord,
  ClientLogUploadRecord,
  ClientLogUploadTaskRecord,
  ContentSafetyCheckRecord,
  DatabaseSeed,
  EmailDeliveryEventRecord,
  FailedEventRecord,
  FeedbackAttachmentRecord,
  FeedbackRecord,
  FileRecord,
  FrogSleepBuddyDomainRelationshipRecord,
  FrogSleepBuddyDomainSlotRecord,
  FrogSleepBuddyInvitationBundleRecord,
  FrogSleepBuddyInvitationDomainDecisionRecord,
  FrogSleepBuddyInvitationEmailAttemptRecord,
  FrogSleepBuddyInvitationEmailDeliveryRecord,
  FrogSleepBuddyInvitationReceiptAttemptRecord,
  FrogSleepBuddyGroupInvitationRecord,
  FrogSleepBuddyGroupMemberRecord,
  FrogSleepBuddyGroupRecord,
  FrogSleepBuddyNotificationDeliveryRecord,
  FrogSleepBuddyNotificationOutboxRecord,
  FrogSleepBuddyNotificationRecord,
  FrogSleepBuddySharingGrantRecord,
  FrogSleepDeviceRecord,
  FrogSleepEntityFilter,
  FrogSleepEntityKind,
  FrogSleepEntityRecord,
  NotificationJobRecord,
  PermissionRecord,
  RolePermissionRecord,
  RoleRecord,
  SmsVerificationRecord,
  UserRecord,
  UserRoleRecord,
} from "../../../shared/types.ts";
import { ApplicationDatabase, type ManagedStateSnapshot } from "../application-database.ts";
import { runPostgresMigrations } from "./migrate.ts";
import { PostgresAiNovelInvitationStore } from "./postgres-ai-novel-invitations.ts";
import { deletePostgresAppUserRuntimeData } from "./postgres-app-user-delete.ts";
import { PostgresAiNovelStatisticsStore } from "./postgres-ai-novel-statistics.ts";
import { PostgresAiNovelBillingStore } from "./postgres-ainovel-billing.ts";
import { PostgresAiNovelConversationStore } from "./postgres-ai-novel-conversation.ts";
import { PostgresAiOutputReportingStore } from "./postgres-ai-output-reporting.ts";
import { PostgresAppUserStore } from "./postgres-app-users.ts";
import { PostgresEmailDeliveryEventStore } from "./postgres-email-delivery-events.ts";
import { PostgresFeedbackConversationStore } from "./postgres-feedback-conversations.ts";
import type { FeedbackConversationRecord } from "../feedback-conversation-store.ts";
import { PostgresFeedbackStore } from "./postgres-feedback.ts";
import { PostgresFrogSleepStore } from "./postgres-frogsleep.ts";
import { PostgresBuddyGroupRepository } from "./postgres-buddy-group-repository.ts";
import { PostgresBuddyGrowthRepository } from "./postgres-buddy-growth-repository.ts";
import { PostgresBuddyCommandTransaction, type FrogSleepBuddyCommandSlotKey } from "./postgres-buddy-command-transaction.ts";
import { PostgresBuddyDecisionSafetyTransaction } from "./postgres-buddy-decision-safety-transaction.ts";
import type { FrogSleepBuddyInvitationDecisionSafetyKey } from "../../../modules/frogsleep/buddy-growth/buddy-decision-safety-key.ts";
import { findPostgresBodyLogProfile, upsertPostgresBodyLogProfile, type BodyLogProfileRecord } from "./postgres-bodylog-profile.ts";
import { PostgresBodyLogSocialStore } from "./postgres-bodylog-social.ts";
import { PostgresBodyLogLeaderboardStore } from "./postgres-bodylog-leaderboard.ts";
import { PostgresBodyLogInvitationStore } from "./postgres-bodylog-invitations.ts";
import { PostgresBodyLogChallengeStore } from "./postgres-bodylog-challenges.ts";
import type { BodyLogAdminStore, BodyLogBuddyStore, BodyLogFeatureFlagStore, BodyLogGroupStore, BodyLogGrowthStore, BodyLogNotificationStore, BodyLogStores, BodyLogSubscriptionStore } from "../../bodylog-store-ports.ts";
import { createBodyLogPostgresStores } from "./postgres-bodylog-store-adapters.ts";
import type { BodyLogBlockRecord, BodyLogFriendRequestRecord, BodyLogFriendshipRecord, BodyLogReportRecord } from "../../../modules/bodylog/bodylog-social.types.ts";
import type { BodyLogDailyAggregate, BodyLogLeaderboardEntryRecord, BodyLogWeeklyGoalSnapshot } from "../../../modules/bodylog/bodylog-scoring.types.ts";
import type { BodyLogInvitationAttributionRecord, BodyLogInvitationRecord } from "../../../modules/bodylog/bodylog-invitation.types.ts";
import type { BodyLogChallengeMemberRecord, BodyLogChallengeRecord } from "../../../modules/bodylog/bodylog-challenge.types.ts";
import { PostgresOperationalRecordsStore } from "./postgres-operational-records.ts";
import { PostgresLightTickRepository } from "./postgres-lighttick-repository.ts";
import { PostgresLlmObservabilityStore } from "./postgres-llm-observability.ts";
import { PostgresAiNovelCreditsStore } from "./postgres-ai-novel-credits.ts";
import { PostgresBodyLogCheckinStore } from "./postgres-bodylog-checkin.ts";
import { seedPostgresDefaults } from "./postgres-seed.ts";
import { PostgresAppRegistryStore } from "./postgres-app-registry.ts";
export class PostgresDatabase extends ApplicationDatabase {
  private get alipayOrders() { return new PostgresAlipayOrders((sql, values) => this.query(sql, values)); }
  override findAiNovelAlipayOrder(id: string) { return this.alipayOrders.findOrder(id); }
  override findAiNovelAlipayIdempotency(user: string, key: string) { return this.alipayOrders.findIdempotency(user, key); }
  override listAiNovelAlipayOrders(user: string, filter: { before: string; after?: string; limit: number }) { return this.alipayOrders.listOrders(user, filter); }
  override listAiNovelAlipayAccess(user: string, now: string) { return this.alipayOrders.listAccess(user, now); }
  override listAiNovelAlipayRecovery(environment: string, merchant: string, seller: string, limit: number) { return this.alipayOrders.listRecovery(environment, merchant, seller, limit); }
  override saveAiNovelAlipayOrder(order: AlipayOrder) { return this.alipayOrders.save(order); }
  private readonly sessionContext = new AsyncLocalStorage<PoolClient>();
  private readonly emailDeliveryEvents: PostgresEmailDeliveryEventStore;
  private readonly appUsers: PostgresAppUserStore;
  private readonly feedback: PostgresFeedbackStore;
  private readonly feedbackConversations: PostgresFeedbackConversationStore;
  private readonly frogSleep: PostgresFrogSleepStore;
  private readonly buddyGroups: PostgresBuddyGroupRepository;
  private readonly buddyGrowth: PostgresBuddyGrowthRepository;
  private readonly buddyCommandTransaction: PostgresBuddyCommandTransaction<PoolClient>;
  private readonly buddyDecisionSafetyTransaction: PostgresBuddyDecisionSafetyTransaction<PoolClient>;
  private readonly aiNovelStatistics: PostgresAiNovelStatisticsStore;
  private readonly aiNovelBilling: PostgresAiNovelBillingStore;
  readonly llmToolUsage = new PostgresLlmToolUsageStore((sql, values) => this.query(sql, values));
  readonly aiNovelConversationStore: PostgresAiNovelConversationStore;
  private readonly aiOutputReporting: PostgresAiOutputReportingStore;
  private readonly operationalRecords: PostgresOperationalRecordsStore;
  private readonly bodyLogSocial: PostgresBodyLogSocialStore;
  private readonly bodyLogLeaderboard: PostgresBodyLogLeaderboardStore;
  private readonly bodyLogInvitations: PostgresBodyLogInvitationStore;
  private readonly bodyLogChallenges: PostgresBodyLogChallengeStore;
  private readonly lightTick: PostgresLightTickRepository;
  readonly llmObservabilityStore: PostgresLlmObservabilityStore;
  override readonly aiNovelInvitationStore: PostgresAiNovelInvitationStore;
  readonly aiNovelCreditsStore: PostgresAiNovelCreditsStore;
  private readonly bodyLogStores: BodyLogStores;
  private readonly bodyLogAdmin: PostgresBodyLogCheckinStore;
  private initialized = false;
  private readonly opsHealth: PostgresOpsHealth;
  private constructor(private readonly pool: PostgresApplicationPool, private readonly seed: DatabaseSeed,
    private readonly storageReader: StorageReader,
    private readonly opsDiagnostics: PostgresApplicationPool,
  ) {
    super();
    this.opsHealth = new PostgresOpsHealth(pool, opsDiagnostics);
    this.aiNovelInvitationStore = new PostgresAiNovelInvitationStore(async () => this.pool.connect());
    this.aiNovelCreditsStore = new PostgresAiNovelCreditsStore(async () => this.pool.connect(), () => this.sessionContext.getStore());
    this.appUsers = new PostgresAppUserStore(async (sql, values = []) => await this.query(sql, values));
    this.emailDeliveryEvents = new PostgresEmailDeliveryEventStore(async (sql, values = []) => await this.query(sql, values));
    this.feedback = new PostgresFeedbackStore(async (sql, values = []) => await this.query(sql, values));
    this.feedbackConversations = new PostgresFeedbackConversationStore(async (sql, values = []) => await this.query(sql, values));
    this.frogSleep = new PostgresFrogSleepStore(async (sql, values = []) => await this.query(sql, values));
    this.buddyGroups = new PostgresBuddyGroupRepository({ query: async (sql, values = []) => await this.query(sql, values) });
    this.buddyGrowth = new PostgresBuddyGrowthRepository({ query: async (sql, values = []) => await this.query(sql, values) });
    this.buddyCommandTransaction = new PostgresBuddyCommandTransaction({ connect: async () => await this.pool.connect(), runWithClient: async (client, fn) => await this.runOnClient(client, fn) });
    this.buddyDecisionSafetyTransaction = new PostgresBuddyDecisionSafetyTransaction({ connect: async () => await this.pool.connect(), runWithClient: async (client, fn) => await this.runOnClient(client, fn) });
    this.aiNovelStatistics = new PostgresAiNovelStatisticsStore(async (sql, values = []) => await this.query(sql, values));
    this.aiNovelBilling = new PostgresAiNovelBillingStore(async (sql, values = []) => await this.query(sql, values));
    this.aiNovelConversationStore = new PostgresAiNovelConversationStore(async (sql, values = []) => await this.query(sql, values));
    this.aiOutputReporting = new PostgresAiOutputReportingStore(async (sql, values = []) => await this.query(sql, values));
    this.operationalRecords = new PostgresOperationalRecordsStore(async (sql, values = []) => await this.query(sql, values));
    this.bodyLogSocial = new PostgresBodyLogSocialStore(async (sql, values = []) => await this.query(sql, values));
    this.bodyLogLeaderboard = new PostgresBodyLogLeaderboardStore(async (sql, values = []) => await this.query(sql, values));
    this.bodyLogInvitations = new PostgresBodyLogInvitationStore(async (sql, values = []) => await this.query(sql, values));
    this.bodyLogChallenges = new PostgresBodyLogChallengeStore(async (sql, values = []) => await this.query(sql, values));
    this.lightTick = new PostgresLightTickRepository({ query: async (sql, values = []) => await this.query(sql, values), connect: async () => await this.pool.connect() }, async operation => await this.withBoundTransaction(operation, "scoped"));
    this.llmObservabilityStore = new PostgresLlmObservabilityStore(async (sql, values = []) => await this.query(sql, values), async () => await this.pool.connect());
    this.bodyLogStores = createBodyLogPostgresStores(async (sql, values = []) => await this.query(sql, values), operation => this.withTransaction(operation));
    this.bodyLogAdmin = new PostgresBodyLogCheckinStore(async (sql, values = []) => await this.query(sql, values));
  }
  private readonly appRegistry = new PostgresAppRegistryStore((sql, values) => this.query(sql, values));
  private readonly users = new PostgresUserStore((sql,values) => this.query(sql,values));
  readonly authIdentityStore = new PostgresAuthIdentityStore((sql, values) => this.query(sql, values));
  private readonly rbac = new PostgresRbacStore((sql,values) => this.query(sql,values));
  getBuddySupportRepository() { return new PostgresBuddySupportRepository((sql, values) => this.query(sql, values)); }
  override getYaoheziHealthStore(): PostgresYaoheziHealthStore { return new PostgresYaoheziHealthStore(this.pool); }
  override getYaoheziProfileStore(): PostgresYaoheziProfileStore { return new PostgresYaoheziProfileStore(this.pool); }
  getSleepGuestStore() { return new PostgresSleepGuestStore((sql,values) => this.query(sql,values), operation => this.withTransaction(operation)); }
  override syncStorage(query: StorageQuery) { return this.storageReader.read(query); }
  readonly aiNovelDeletions = new PostgresDeletionQueue((sql, values) => this.query(sql, values));

  // Deletion, sign-in and billing share the same account locks. Transfers lock both
  // sides in a stable order. Reuse any caller transaction and its connection.
  override withAiNovelAccounts<T>(uids: readonly string[], operation: () => Promise<T>): Promise<T> {
    return this.withBoundTransaction(async () => {
      await this.query("SET LOCAL lock_timeout = '500ms'");
      await this.query(
        "SELECT id FROM zook_app_users WHERE app_id='ai_novel' AND user_id=ANY($1::text[]) ORDER BY user_id FOR UPDATE",
        [uids],
      );
      return operation();
    }, "scoped");
  }

  override async purgeExpiredBooks() {
    await this.pool.withRequestClient(purgeExpiredBooks);
  }
  override async cloudSync(owner: string, limits: import("../../../modules/ai-novel/sync/protocol.ts").Policy,
    action: string, body: Record<string, unknown>) {
    return this.pool.withRequestClient(async client => {
      await client.query("BEGIN");
      try {
        // A request authenticated before deletion may still be waiting for a connection.
        const [, uid] = JSON.parse(owner);
        const member = await client.query(
          "SELECT status FROM zook_app_users WHERE app_id='ai_novel' AND user_id=$1 FOR SHARE", [uid]);
        if (member.rows[0]?.status !== "ACTIVE") forbidden("APP_MEMBER_DELETED", "Account unavailable.");
        const result = await syncCommand(client, owner, limits, action, body);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    });
  }
  getPersonalSyncRepository() { return new PostgresPersonalSyncRepository(() => this.pool.connect(), () => this.sessionContext.getStore()); }
  getFrogSleepAdminStore() { return new PostgresFrogSleepAdminStore((sql, values) => this.query(sql, values)); }
  getLightTickRepository(): PostgresLightTickRepository { return this.lightTick; }
  getBodyLogBuddyStore(): BodyLogBuddyStore { return this.bodyLogStores.buddy; }
  getCheckInGroupStore(): BodyLogGroupStore { return this.bodyLogStores.group; }
  getSubscriptionStore(): BodyLogSubscriptionStore { return this.bodyLogStores.subscription; }
  getGrowthStore(): BodyLogGrowthStore { return this.bodyLogStores.growth; }
  getBodyLogNotificationStore(): BodyLogNotificationStore { return this.bodyLogStores.notification; }
  getBodyLogFeatureFlagStore(): BodyLogFeatureFlagStore { return this.bodyLogStores.flags; }
  getBodyLogRetentionStore(): BodyLogStores['retention'] { return this.bodyLogStores.retention; }
  getBodyLogJobStore(): BodyLogStores['jobs'] { return this.bodyLogStores.jobs; }
  getBodyLogAdminStore(): BodyLogAdminStore { return this.bodyLogStores.admin; }
  static async create(
    connectionString: string,
    seed: DatabaseSeed = {},
    options: { migrationConnectionString?: string; poolMax?: number } = {},
  ): Promise<PostgresDatabase> {
    await runPostgresMigrations({
      connectionString: options.migrationConnectionString?.trim() || connectionString,
      log: (message) => console.log(message),
    });
    const pool = new PostgresApplicationPool({ connectionString, max: options.poolMax, application_name: zookAppPoolName });
    const database = new PostgresDatabase(pool, seed, new StorageReader(storagePool(connectionString)), new PostgresApplicationPool({ connectionString, max: 1 }));
    await database.initialize();
    return database;
  }
  override async withAppUserDataTransaction<T>(appId: string, userId: string, fn: () => Promise<T> | T): Promise<T> {
    return await this.withBoundTransaction(async () => {
      if(appId==="lighttick")await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`lighttick-owner:${appId}:${userId}`]);
      const lock = () => this.query("SELECT id FROM zook_app_users WHERE app_id = $1 AND user_id = $2 FOR UPDATE", [appId, userId]);
      if (!(await lock()).rows.length) {
        await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(["owner", appId, userId])]);
        await lock();
      }
      return fn();
    }, "scoped");
  }
  // Multi-row invariants without a single natural parent (e.g. buddy decisions).
  // Do not retry callbacks here: a callback may have produced a side effect.
  override withTransaction<T>(fn: () => Promise<T> | T): Promise<T> {
    return this.withBoundTransaction(fn, "serializable");
  }

  override withResourceTransaction<T>(keys: readonly string[], fn: () => Promise<T> | T): Promise<T> {
    return this.withBoundTransaction(async () => {
      for (const key of [...new Set(keys)].sort()) {
        await this.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
      }
      return fn();
    }, "scoped");
  }

  override async withExclusiveSession<T>(fn: () => Promise<T> | T): Promise<T> {
    return await this.withBoundTransaction(fn, "maintenance");
  }
  private async runOnClient<T>(client: PoolClient, fn: () => Promise<T> | T): Promise<T> {
    try {
      return await this.sessionContext.run(client, fn);
    } finally {
      await this.aiNovelCreditsStore.drain(client);
    }
  }

  private async withBoundTransaction<T>(fn: () => Promise<T> | T, mode: "scoped" | "maintenance" | "serializable"): Promise<T> {
    const existingClient = this.sessionContext.getStore();
    if (existingClient) return await fn();
    return await this.pool.withRequestClient(async client => {
      try {
<<<<<<< HEAD
        await client.query(mode === "serializable" ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN");
        if (mode === "maintenance") await client.query("SELECT pg_advisory_xact_lock($1)", [zookRequestLockKey]);
        const result = await this.runOnClient(client, fn);
=======
        await client.query("BEGIN");
        if (globallySerialized) await client.query("SELECT pg_advisory_xact_lock($1)", [zookRequestLockKey]);
        const result = await this.sessionContext.run(client, async () => await fn());
>>>>>>> feature/lighttick-november-integration
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    });
  }
  override async withNewUserTransaction<T>(_userId: string, fn: () => Promise<T> | T): Promise<T> {
    return this.withAuthSavepoint(fn);
  }
  override withOptionalIdentityBinding<T>(operation: () => Promise<T>): Promise<T> {
    return this.withAuthSavepoint(operation);
  }
  private withAuthSavepoint<T>(fn: () => Promise<T> | T): Promise<T> {
    return this.withTransaction(async () => {
      await this.query("SAVEPOINT auth_change");
      try {
        const result = await fn();
        await this.query("RELEASE SAVEPOINT auth_change");
        return result;
      } catch (error) {
        await this.query("ROLLBACK TO SAVEPOINT auth_change");
        await this.query("RELEASE SAVEPOINT auth_change");
        throw error;
      }
    });
  }
  override async withFrogSleepBuddyCommandTransaction<T>(slotKeys: FrogSleepBuddyCommandSlotKey[], fn: () => Promise<T> | T): Promise<T> { return await this.buddyCommandTransaction.run(slotKeys, fn); }
  override async withFrogSleepBuddyInvitationDecisionSafetyTransaction<T>(key: FrogSleepBuddyInvitationDecisionSafetyKey, fn: () => Promise<T> | T): Promise<T> { return await this.buddyDecisionSafetyTransaction.run(key, fn); }
  override async close(): Promise<void> {
    await Promise.all([this.storageReader.close(), this.pool.end(), this.opsDiagnostics.end()]);
  }
  override getOpsHealthStore() { return this.opsHealth; }
  override async exportManagedState(): Promise<ManagedStateSnapshot> {
    return {
      apps: await this.listApps(),
      roles: await this.listRoles(),
      rolePermissions: await this.listRolePermissions(),
      appConfigs: await this.listAppConfigs(),
    };
  }
  override async listApps(): Promise<AppRecord[]> { return await this.appRegistry.listApps(); }
  override async listAppIds(): Promise<string[]> { return await this.appRegistry.listAppIds(); }
  override async findApp(appId: string): Promise<AppRecord | undefined> { return await this.appRegistry.findApp(appId); }
  override async findAppByApiDomain(hostname: string): Promise<AppRecord | undefined> { return await this.appRegistry.findAppByApiDomain(hostname); }
  override async insertApp(record: AppRecord): Promise<void> { await this.appRegistry.insertApp(record); }
  override async updateAppNames(appId: string, name: string, nameI18n: AppNameI18n): Promise<void> { await this.appRegistry.updateAppNames(appId, name, nameI18n); }
  override async deleteApp(appId: string): Promise<void> { await this.appRegistry.deleteApp(appId); }
  override async listAppUsers(appId?: string): Promise<AppUserRecord[]> {
    return await this.appUsers.list(appId);
  }
  override async findAppUser(appId: string, userId: string): Promise<AppUserRecord | undefined> {
    return await this.appUsers.find(appId, userId);
  }
  override async insertAppUser(record: AppUserRecord): Promise<void> {
    await this.appUsers.insert(record);
  }

  override async updateAppUserStatus(
    appId: string,
    userId: string,
    status: AppUserRecord["status"],
    updatedAt?: string,
  ): Promise<AppUserRecord | undefined> {
    return await this.appUsers.updateStatus(appId, userId, status, updatedAt);
  }
  override async finalizeAppUserAccountRegion(
    appId: string,
    userId: string,
    accountRegion: Exclude<AppUserRecord["accountRegion"], "UNKNOWN">,
  ): Promise<AppUserRecord | undefined> {
    return await this.appUsers.finalizeAccountRegion(appId, userId, accountRegion);
  }
  override async deleteAppUserRuntimeData(
    appId: string,
    userId: string,
    deletedAt = new Date().toISOString(),
  ): Promise<void> {
    if (appId === "ai_novel") {
      await this.softDeleteAiNovelBillingAccount("ai_novel", userId, deletedAt);
    }
    await deletePostgresAppUserRuntimeData(
      async (sql, values = []) => await this.query(sql, values),
      appId,
      userId,
    );
  }
  override async findBodyLogProfile(appId: string, userId: string): Promise<BodyLogProfileRecord | undefined> { return await findPostgresBodyLogProfile(async (sql, values) => await this.query(sql, values), appId, userId); }
  override async listBodyLogProfilesByIds(appId: string, userIds: string[]): Promise<Map<string, BodyLogProfileRecord>> { return await this.bodyLogSocial.listBodyLogProfilesByIds(appId, userIds); }
  override async upsertBodyLogProfile(record: BodyLogProfileRecord): Promise<BodyLogProfileRecord> { return await upsertPostgresBodyLogProfile(async (sql, values) => await this.query(sql, values), record); }
  override async listBodyLogFriendRequests(appId: string): Promise<BodyLogFriendRequestRecord[]> { return await this.bodyLogSocial.listFriendRequests(appId); }
  override async upsertBodyLogFriendRequest(record: BodyLogFriendRequestRecord): Promise<BodyLogFriendRequestRecord> { return await this.bodyLogSocial.upsertFriendRequest(record); }
  override async listBodyLogFriendships(appId: string): Promise<BodyLogFriendshipRecord[]> { return await this.bodyLogSocial.listFriendships(appId); }
  override async insertBodyLogFriendship(record: BodyLogFriendshipRecord): Promise<void> { await this.bodyLogSocial.insertFriendship(record); }
  override async deleteBodyLogFriendship(appId: string, userId: string, friendUserId: string): Promise<void> { await this.bodyLogSocial.deleteFriendship(appId, userId, friendUserId); }
  override async listBodyLogBlocks(appId: string): Promise<BodyLogBlockRecord[]> { return await this.bodyLogSocial.listBlocks(appId); }
  override async insertBodyLogBlock(record: BodyLogBlockRecord): Promise<void> { await this.bodyLogSocial.insertBlock(record); }
  override async deleteBodyLogBlock(appId: string, blockerUserId: string, blockedUserId: string): Promise<void> { await this.bodyLogSocial.deleteBlock(appId, blockerUserId, blockedUserId); }
  override async insertBodyLogReport(record: BodyLogReportRecord): Promise<void> { await this.bodyLogSocial.insertReport(record); }
  override async listBodyLogReports(appId: string, reporterUserId: string): Promise<BodyLogReportRecord[]> { return await this.bodyLogSocial.listReports(appId, reporterUserId); }
  override async findBodyLogWeeklyGoalSnapshot(appId: string, userId: string, seasonLabel: string): Promise<BodyLogWeeklyGoalSnapshot | undefined> { return await this.bodyLogLeaderboard.findSnapshot(appId, userId, seasonLabel); }
  override async upsertBodyLogWeeklyGoalSnapshot(record: BodyLogWeeklyGoalSnapshot): Promise<BodyLogWeeklyGoalSnapshot> { return await this.bodyLogLeaderboard.upsertSnapshot(record); }
  override async listBodyLogDailyAggregates(appId: string, userId: string, seasonLabel: string): Promise<BodyLogDailyAggregate[]> { return await this.bodyLogLeaderboard.listAggregates(appId, userId, seasonLabel); }
  override async upsertBodyLogDailyAggregate(record: BodyLogDailyAggregate): Promise<BodyLogDailyAggregate> { return await this.bodyLogLeaderboard.upsertAggregate(record); }
  override async findBodyLogLeaderboardEntry(appId: string, userId: string, seasonLabel: string): Promise<BodyLogLeaderboardEntryRecord | undefined> { return await this.bodyLogLeaderboard.findEntry(appId, userId, seasonLabel); }
  override async upsertBodyLogLeaderboardEntry(record: BodyLogLeaderboardEntryRecord): Promise<BodyLogLeaderboardEntryRecord> { return await this.bodyLogLeaderboard.upsertEntry(record); }
  override async listBodyLogLeaderboardEntries(appId: string, seasonLabel: string): Promise<BodyLogLeaderboardEntryRecord[]> { return await this.bodyLogLeaderboard.listEntries(appId, seasonLabel); }
  override async findBodyLogInvitationByTokenHash(appId: string, tokenHash: string): Promise<BodyLogInvitationRecord | undefined> { return await this.bodyLogInvitations.findByTokenHash(appId, tokenHash); }
  override async findBodyLogInvitationByCode(appId: string, code: string): Promise<BodyLogInvitationRecord | undefined> { return await this.bodyLogInvitations.findByCode(appId, code); }
  override async updateBodyLogInvitation(record: BodyLogInvitationRecord): Promise<void> { await this.bodyLogInvitations.updateInvitation(record); }
  override async insertBodyLogInvitation(record: BodyLogInvitationRecord): Promise<void> { await this.bodyLogInvitations.insertInvitation(record); }
  override async listBodyLogInvitations(appId: string, inviterUserId: string): Promise<BodyLogInvitationRecord[]> { return await this.bodyLogInvitations.listInvitations(appId, inviterUserId); }
  override async insertBodyLogInvitationAttribution(record: BodyLogInvitationAttributionRecord): Promise<void> { await this.bodyLogInvitations.insertAttribution(record); }
  override async updateBodyLogInvitationAttribution(record: BodyLogInvitationAttributionRecord): Promise<void> { await this.bodyLogInvitations.updateAttribution(record); }
  override async listBodyLogInvitationAttributions(appId: string): Promise<BodyLogInvitationAttributionRecord[]> { return await this.bodyLogInvitations.listAttributions(appId); }
  override async insertBodyLogChallenge(record: BodyLogChallengeRecord): Promise<void> { await this.bodyLogChallenges.insertChallenge(record); }
  override async updateBodyLogChallenge(record: BodyLogChallengeRecord): Promise<void> { await this.bodyLogChallenges.updateChallenge(record); }
  override async listBodyLogChallenges(appId: string): Promise<BodyLogChallengeRecord[]> { return await this.bodyLogChallenges.listChallenges(appId); }
  override async insertBodyLogChallengeMembers(records: BodyLogChallengeMemberRecord[]): Promise<void> { await this.bodyLogChallenges.insertMembers(records); }
  override async updateBodyLogChallengeMember(record: BodyLogChallengeMemberRecord): Promise<void> { await this.bodyLogChallenges.updateMember(record); }
  override async listBodyLogChallengeMembers(appId: string): Promise<BodyLogChallengeMemberRecord[]> { return await this.bodyLogChallenges.listMembers(appId); }
  override async listRoles(appId?: string): Promise<RoleRecord[]> { return await this.rbac.listRoles(appId); }
  override async findRole(appId: string, roleCode: string): Promise<RoleRecord | undefined> { return await this.rbac.findRole(appId, roleCode); }
  override async insertRoles(records: RoleRecord[]): Promise<void> { return await this.rbac.insertRoles(records); }
  override async listPermissions(): Promise<PermissionRecord[]> { return await this.rbac.listPermissions(); }
  override async insertRolePermissions(records: RolePermissionRecord[]): Promise<void> { return await this.rbac.insertRolePermissions(records); }
  override async findUserRole(appId: string, userId: string, roleId: string): Promise<UserRoleRecord | undefined> { return await this.rbac.findUserRole(appId, userId, roleId); }
  override async insertUserRole(record: UserRoleRecord): Promise<void> { return await this.rbac.insertUserRole(record); }
  override async getPermissionCodes(appId: string, userId: string): Promise<string[]> { return await this.rbac.getPermissionCodes(appId, userId); }

  override async findUserById(userId: string) { return await this.users.findUserById(userId); }
  override async findUserByAccount(account: string) { return await this.users.findUserByAccount(account); }
  override async findUserByPhone(phone: string) { return await this.users.findUserByPhone(phone); }
  override async insertUser(record: UserRecord) { return await this.users.insertUser(record); }
  override async updateUserEmail(userId: string, email: string) { return await this.users.updateUserEmail(userId,email); }
  override async updateUserPassword(userId: string, passwordHash: string, passwordAlgo: string) { return await this.users.updateUserPassword(userId,passwordHash,passwordAlgo); }

  override async insertAuditLog(record: AuditLogRecord): Promise<void> {
    await this.query(
      `INSERT INTO zook_audit_logs (
         id, app_id, actor_user_id, action, resource_type, resource_id, resource_owner_user_id, payload, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::timestamptz)`,
      [
        record.id,
        record.appId,
        record.actorUserId ?? null,
        record.action,
        record.resourceType,
        record.resourceId ?? null,
        record.resourceOwnerUserId ?? null,
        JSON.stringify(record.payload ?? {}),
        record.createdAt,
      ],
    );
  }

  override async listAppConfigs(appId?: string): Promise<AppConfigRecord[]> { return await this.appRegistry.listAppConfigs(appId); }
  override async findAppConfig(appId: string, configKey: string): Promise<AppConfigRecord | undefined> { return await this.appRegistry.findAppConfig(appId, configKey); }
  override async upsertAppConfig(record: AppConfigRecord): Promise<AppConfigRecord> { return await this.appRegistry.upsertAppConfig(record); }
  override async deleteAppConfigsByApp(appId: string): Promise<void> { await this.appRegistry.deleteAppConfigsByApp(appId); }

  override async insertAnalyticsEvents(records: AnalyticsEventRecord[]): Promise<void> {
    await this.operationalRecords.insertAnalyticsEvents(records);
  }

  override async listAnalyticsEvents(appId: string): Promise<AnalyticsEventRecord[]> {
    return await this.operationalRecords.listAnalyticsEvents(appId);
  }

  private readonly filePurges=new PostgresFilePurgeStore((sql,args)=>this.query(sql,args));
  override enqueueFilePurge=(appId:string,userId:string,key:string)=>this.filePurges.enqueue(appId,userId,key);
  override claimFilePurges=(limit:number,now:Date)=>this.filePurges.claim(limit,now);
  override completeFilePurge=(task:FilePurgeTask)=>this.filePurges.complete(task);
  override deferFilePurge=(task:FilePurgeTask,now:Date)=>this.filePurges.defer(task,now);
  override async insertFile(record: FileRecord): Promise<void> {
    await this.operationalRecords.insertFile(record);
  }
  override async findFileByOwnerAndStorageKey(appId: string, ownerUserId: string, storageKey: string): Promise<FileRecord | undefined> {
    return await this.operationalRecords.findFileByOwnerAndStorageKey(
      appId,
      ownerUserId,
      storageKey,
    );
  }
  override async findFileByAppAndStorageKey(appId: string, storageKey: string): Promise<FileRecord | undefined> {
    return await this.operationalRecords.findFileByAppAndStorageKey(
      appId,
      storageKey,
    );
  }
  override async confirmFile(fileId: string, mimeType: string, sizeBytes: number): Promise<FileRecord | undefined> {
    return await this.operationalRecords.confirmFile(fileId, mimeType, sizeBytes);
  }
  override async listSmsVerificationRecords(appId?: string): Promise<SmsVerificationRecord[]> {
    return await this.operationalRecords.listSmsVerificationRecords(appId);
  }
  override async findSmsVerificationRecord(recordId: string): Promise<SmsVerificationRecord | undefined> {
    return await this.operationalRecords.findSmsVerificationRecord(recordId);
  }
  override async insertSmsVerificationRecord(record: SmsVerificationRecord): Promise<void> {
    await this.operationalRecords.insertSmsVerificationRecord(record);
  }
  override async updateSmsVerificationRecord(
    recordId: string,
    patch: Partial<
      Pick<
        SmsVerificationRecord,
        "status" | "providerRequestId" | "providerSerialNo" | "providerMessage" | "consumedAt" | "failedAt" | "revealCount" | "lastRevealedAt" | "updatedAt"
      >
    >,
  ): Promise<void> {
    await this.operationalRecords.updateSmsVerificationRecord(recordId, patch);
  }
  override async deleteSmsVerificationRecordsCreatedBefore(cutoffIso: string): Promise<number> {
    return await this.operationalRecords.deleteSmsVerificationRecordsCreatedBefore(cutoffIso);
  }
  override async insertEmailDeliveryEvent(record: EmailDeliveryEventRecord): Promise<void> {
    await this.emailDeliveryEvents.insert(record);
  }
  override async listEmailDeliveryEvents(filter: {
    event?: EmailDeliveryEventRecord["event"];
    email?: string;
    limit?: number;
  } = {}): Promise<EmailDeliveryEventRecord[]> {
    return await this.emailDeliveryEvents.list(filter);
  }
  override getFeedbackConversationStore() { return this.feedbackConversations; }
  override async insertFeedback(record: FeedbackRecord, attachments: FeedbackAttachmentRecord[]): Promise<void> {
    await this.feedback.insert(record, attachments);
  }
  override async listFeedbackRecords(filter: {
    appId: string;
    userId?: string;
    ipHash?: string;
    status?: FeedbackRecord["status"];
    createdAtFromIso?: string;
    limit?: number;
    orderByActivity?: boolean;
    needsReply?: boolean;
  }): Promise<FeedbackConversationRecord[]> {
    return await this.feedback.list(filter);
  }
  override async updateFeedbackStatus(appId: string, feedbackId: string, status: FeedbackRecord["status"]): Promise<FeedbackRecord | undefined> {
    return await this.feedback.updateStatus(appId, feedbackId, status);
  }
  override async listFeedbackAttachments(feedbackIds: string[]): Promise<FeedbackAttachmentRecord[]> {
    return await this.feedback.listAttachments(feedbackIds);
  }
  override async findFeedbackAttachment(appId: string, feedbackId: string, attachmentId: string): Promise<FeedbackAttachmentRecord | undefined> {
    return await this.feedback.findAttachment(appId, feedbackId, attachmentId);
  }
  override async insertAiOutputReport(record: AiOutputReportRecord): Promise<void> { await this.aiOutputReporting.insertReport(record); }
  override async findAiOutputReportBySubmission(appId: string, userId: string, submissionId: string): Promise<AiOutputReportRecord | undefined> { return await this.aiOutputReporting.findReportBySubmission(appId, userId, submissionId); }
  override async findAiOutputReportById(appId: string, reportId: string): Promise<AiOutputReportRecord | undefined> { return await this.aiOutputReporting.findReportById(appId, reportId); }
  override async listAiOutputReports(filter: { appId: string; userId?: string; category?: AiOutputReportRecord["category"]; status?: AiOutputReportRecord["status"]; createdAtFromIso?: string; limit?: number }): Promise<AiOutputReportRecord[]> { return await this.aiOutputReporting.listReports(filter); }
  override async updateAiOutputReportStatus(appId: string, reportId: string, status: AiOutputReportRecord["status"], resolutionCode?: string, resolutionNote?: string): Promise<AiOutputReportRecord | undefined> { return await this.aiOutputReporting.updateReportStatus(appId, reportId, status, resolutionCode, resolutionNote); }
  override async insertAiOutputReaction(record: AiOutputReactionRecord): Promise<void> { await this.aiOutputReporting.insertReaction(record); }
  override async findAiOutputReactionBySubmission(appId: string, userId: string, submissionId: string): Promise<AiOutputReactionRecord | undefined> { return await this.aiOutputReporting.findReactionBySubmission(appId, userId, submissionId); }
  override async upsertAiNovelStatisticsSnapshot(record: AiNovelStatisticsSnapshotRecord): Promise<void> { await this.aiNovelStatistics.upsertSnapshot(record); }
  override async findAiNovelStatisticsSnapshot(appId: string, userId: string): Promise<AiNovelStatisticsSnapshotRecord | undefined> { return await this.aiNovelStatistics.findSnapshot(appId, userId); }
  override async replaceAiNovelDailyWritingStats(appId: string, userId: string, records: AiNovelDailyStatisticsRecord[], updatedAt: string): Promise<void> { await this.aiNovelStatistics.replaceDailyWritingStats(appId, userId, records, updatedAt); }
  override async incrementAiNovelDailyTokenUsage(appId: string, userId: string, date: string, tokens: number, updatedAt: string, source?: "chat" | "embedding"): Promise<void> { await this.aiNovelStatistics.incrementDailyTokenUsage(appId, userId, date, tokens, updatedAt, source); }
  override async listAiNovelDailyStatistics(filter: { appId: string; userId: string; dateFrom?: string; dateTo?: string }): Promise<AiNovelDailyStatisticsRecord[]> {
    return await this.aiNovelStatistics.listDailyStatistics(filter);
  }
  override async findAiNovelBillingMembership(appId: "ai_novel", userId: string): Promise<AiNovelBillingMembershipRecord | undefined> { return await this.aiNovelBilling.findMembership(appId, userId); }
  override async listBillingAdminMemberships(filter: import("../../../shared/types/billing-admin.ts").BillingMembershipFilter) { return await this.aiNovelBilling.listAdminMemberships(filter); }
  override async getBillingAdminRevenue(filter: import("../../../shared/types/billing-admin.ts").BillingSummaryFilter) {
    const { queryBillingRevenue } = await import("./postgres-billing-admin.ts");
    return await queryBillingRevenue(async (sql, values) => await this.query(sql, values), filter);
  }
  override async upsertAiNovelBillingMembership(record: AiNovelBillingMembershipRecord): Promise<void> { await this.aiNovelBilling.upsertMembership(record); }
  override async upsertAiNovelBillingTransaction(record: AiNovelBillingTransactionRecord): Promise<void> { await this.aiNovelBilling.upsertTransaction(record); }
  override async listAiNovelBillingTransactions(appId: "ai_novel", userId: string): Promise<AiNovelBillingTransactionRecord[]> { return await this.aiNovelBilling.listTransactions(appId, userId); }
  override async listAiNovelBillingAdminOrders(filter: AiNovelBillingAdminOrderFilter): Promise<AiNovelBillingTransactionRecord[]> { return await this.aiNovelBilling.listAdminOrders(filter); }
  override async findAiNovelBillingAdminOrder(filter: AiNovelBillingAdminOrderDetailFilter): Promise<AiNovelBillingTransactionRecord | undefined> { return await this.aiNovelBilling.findAdminOrder(filter); }
  override async listAiNovelBillingAdminEvents(filter: AiNovelBillingAdminEventFilter): Promise<AiNovelBillingAdminEventPage> { return await this.aiNovelBilling.listAdminEvents(filter); }
  override async findAiNovelBillingWebhookEvent(appId: "ai_novel", eventId: string): Promise<AiNovelBillingWebhookEventRecord | undefined> { return await this.aiNovelBilling.findWebhookEvent(appId, eventId); }
  override async insertAiNovelBillingWebhookEvent(record: AiNovelBillingWebhookEventRecord): Promise<boolean> { return await this.aiNovelBilling.insertWebhookEvent(record); }
  override async softDeleteAiNovelBillingAccount(appId: "ai_novel", userId: string, deletedAt: string): Promise<void> {
    await this.aiNovelBilling.softDeleteAccount(appId, userId, deletedAt);
    await this.query("UPDATE zook_ai_novel_alipay_orders SET record = jsonb_set(record, '{accountDeletedAt}', to_jsonb($2::text)) WHERE user_id = $1 AND record->>'accountDeletedAt' IS NULL", [userId, deletedAt]);
  }
  override async withFrogSleepNotificationLock<T>(key: string, operation: () => Promise<T> | T): Promise<T> { return await withPostgresNotificationLock<T>({ client: this.sessionContext.getStore(), connect: async () => await this.pool.connect(), runWithClient: async (client, fn) => await this.runOnClient(client, fn) }, key, operation); }
  override async insertNotificationJob(record: NotificationJobRecord): Promise<void> {
    await this.operationalRecords.insertNotificationJob(record);
  }
  override async findNotificationJob(jobId: string): Promise<NotificationJobRecord | undefined> {
    return await this.operationalRecords.findNotificationJob(jobId);
  }
  override async updateNotificationJob(
    jobId: string,
    patch: Partial<Pick<NotificationJobRecord, "status" | "retryCount" | "payload">>,
  ): Promise<NotificationJobRecord | undefined> {
    return await this.operationalRecords.updateNotificationJob(jobId, patch);
  }
  override async upsertFrogSleepDevice(record: FrogSleepDeviceRecord): Promise<FrogSleepDeviceRecord> { return await this.frogSleep.upsertDevice(record); }
  override async deleteFrogSleepDevice(appId: string, userId: string, deviceId: string): Promise<FrogSleepDeviceRecord | undefined> { return await this.frogSleep.deleteDevice(appId, userId, deviceId); }
  override async listFrogSleepDevices(filter: { appId: string; userId?: string; pushEnabled?: boolean; includeDeleted?: boolean }): Promise<FrogSleepDeviceRecord[]> { return await this.frogSleep.listDevices(filter); }
  override async upsertFrogSleepFocusSession(record: FrogSleepEntityRecord) { return await new PostgresFocusSessionStore((sql, values) => this.query(sql, values)).upsert(record); }
  override async insertFrogSleepEntity(record: FrogSleepEntityRecord): Promise<void> { await this.frogSleep.insertEntity(record); }
  override async findFrogSleepEntity(kind: FrogSleepEntityKind, appId: string, id: string): Promise<FrogSleepEntityRecord | undefined> { return await this.frogSleep.findEntity(kind, appId, id); }
  override async findFrogSleepPersonalRecord(kind: FrogSleepEntityKind, ownerUserId: string, clientId: string): Promise<FrogSleepEntityRecord | undefined> { return await this.frogSleep.findPersonalRecord(kind, ownerUserId, clientId); }
  override async findFrogSleepEntityByCode(kind: FrogSleepEntityKind, appId: string, code: string): Promise<FrogSleepEntityRecord | undefined> { return await this.frogSleep.findEntityByCode(kind, appId, code); }
  override async findFrogSleepEntityByToken(kind: FrogSleepEntityKind, appId: string, token: string): Promise<FrogSleepEntityRecord | undefined> { return await this.frogSleep.findEntityByToken(kind, appId, token); }
  override async listFrogSleepEntities(filter: FrogSleepEntityFilter): Promise<FrogSleepEntityRecord[]> { return await this.frogSleep.listEntities(filter); }
  override async updateFrogSleepEntity(kind: FrogSleepEntityKind, appId: string, id: string, patch: Partial<Omit<FrogSleepEntityRecord, "id" | "kind" | "appId" | "createdAt">>): Promise<FrogSleepEntityRecord | undefined> { return await this.frogSleep.updateEntity(kind, appId, id, patch); }
  override async upsertFrogSleepBuddySharingGrant(record: FrogSleepBuddySharingGrantRecord): Promise<FrogSleepBuddySharingGrantRecord> { return await this.buddyGrowth.upsertGrant(record); }
  override async listFrogSleepBuddySharingGrants(appId: string, relationshipId: string): Promise<FrogSleepBuddySharingGrantRecord[]> { return await this.buddyGrowth.listGrants(appId, relationshipId); }
  override async findFrogSleepBuddySharingGrant(appId: string, grantId: string): Promise<FrogSleepBuddySharingGrantRecord | undefined> { return await this.buddyGrowth.findGrant(appId, grantId); }
  override async updateFrogSleepBuddySharingGrant(appId: string, grantId: string, expectedVersion: number, state: FrogSleepBuddySharingGrantRecord["state"]): Promise<FrogSleepBuddySharingGrantRecord | undefined> { return await this.buddyGrowth.updateGrant(appId, grantId, expectedVersion, state); }
  override async markFrogSleepBuddyInvitationRead(appId: string, bundleId: string, userId: string) { return await this.buddyGrowth.markInvitationRead(appId, bundleId, userId); }
  override async upsertFrogSleepBuddyInvitationBundle(record: FrogSleepBuddyInvitationBundleRecord): Promise<FrogSleepBuddyInvitationBundleRecord> { return await this.buddyGrowth.upsertBundle(record); } override async findFrogSleepBuddyInvitationBundle(appId: string, bundleId: string): Promise<FrogSleepBuddyInvitationBundleRecord | undefined> { return await this.buddyGrowth.findBundle(appId, bundleId); } override async listFrogSleepBuddyInvitationBundles(input: { appId: string; userId: string; direction: "incoming" | "outgoing"; recipientEmailHash?: string; recipientEmail?: string }): Promise<FrogSleepBuddyInvitationBundleRecord[]> { return await this.buddyGrowth.listBundles(input); }
  override async findFrogSleepBuddyInvitationBundleByCode(appId: string, code: string): Promise<FrogSleepBuddyInvitationBundleRecord | undefined> { return await this.buddyGrowth.findBundleByCode(appId, code); } override async findFrogSleepBuddyInvitationBundleByToken(appId: string, token: string): Promise<FrogSleepBuddyInvitationBundleRecord | undefined> { return await this.buddyGrowth.findBundleByToken(appId, token); } override async enqueueFrogSleepBuddyInvitationEmailDelivery(record: FrogSleepBuddyInvitationEmailDeliveryRecord): Promise<FrogSleepBuddyInvitationEmailDeliveryRecord> { return await this.buddyGrowth.enqueueInvitationEmailDelivery(record); } override async findFrogSleepBuddyInvitationEmailDelivery(appId: string, invitationId: string): Promise<FrogSleepBuddyInvitationEmailDeliveryRecord | undefined> { return await this.buddyGrowth.findInvitationEmailDelivery(appId, invitationId); } override async findFrogSleepBuddyInvitationEmailDeliveryByProviderMessageId(providerMessageId: string): Promise<FrogSleepBuddyInvitationEmailDeliveryRecord | undefined> { return await this.buddyGrowth.findInvitationEmailDeliveryByProviderMessageId(providerMessageId); }
  override async listFrogSleepBuddyInvitationEmailDeliveries(filter: { invitationId?: string; status?: FrogSleepBuddyInvitationEmailDeliveryRecord["status"]; limit?: number } = {}): Promise<FrogSleepBuddyInvitationEmailDeliveryRecord[]> { return await this.buddyGrowth.listInvitationEmailDeliveries(filter); } override async claimReadyFrogSleepBuddyInvitationEmailDeliveries(nowIso: string, limit: number): Promise<FrogSleepBuddyInvitationEmailDeliveryRecord[]> { return await this.buddyGrowth.claimReadyInvitationEmailDeliveries(nowIso, limit); } override async updateFrogSleepBuddyInvitationEmailDelivery(id: string, patch: Partial<Omit<FrogSleepBuddyInvitationEmailDeliveryRecord, "id" | "appId" | "invitationId" | "createdAt">>): Promise<FrogSleepBuddyInvitationEmailDeliveryRecord | undefined> { return await this.buddyGrowth.updateInvitationEmailDelivery(id, patch); } override async insertFrogSleepBuddyInvitationEmailAttempt(record: FrogSleepBuddyInvitationEmailAttemptRecord): Promise<FrogSleepBuddyInvitationEmailAttemptRecord> { return await this.buddyGrowth.insertInvitationEmailAttempt(record); } override async listFrogSleepBuddyInvitationEmailAttempts(appId: string, deliveryId: string): Promise<FrogSleepBuddyInvitationEmailAttemptRecord[]> { return await this.buddyGrowth.listInvitationEmailAttempts(appId, deliveryId); }
  override async lockFrogSleepBuddyDomainSlots(keys: FrogSleepBuddyCommandSlotKey[]): Promise<void> { await lockBuddySlots(async (sql, values = []) => await this.query(sql, values), keys); }
  override async lockFrogSleepBuddyInvitationBundle(appId: string, invitationId: string): Promise<void> { await this.query("SELECT id FROM zook_frogsleep_buddy_invitation_bundles WHERE app_id=$1 AND id=$2 FOR UPDATE", [appId, invitationId]); }
  override async upsertFrogSleepBuddyInvitationDomainDecision(record: FrogSleepBuddyInvitationDomainDecisionRecord): Promise<FrogSleepBuddyInvitationDomainDecisionRecord> { return await this.buddyGrowth.upsertInvitationDomainDecision(record); }
  override async findFrogSleepBuddyInvitationDomainDecision(appId: string, invitationId: string, domain: FrogSleepBuddyInvitationDomainDecisionRecord["domain"]): Promise<FrogSleepBuddyInvitationDomainDecisionRecord | undefined> { return await this.buddyGrowth.findInvitationDomainDecision(appId, invitationId, domain); }
  override async listFrogSleepBuddyInvitationDomainDecisions(appId: string, invitationId: string): Promise<FrogSleepBuddyInvitationDomainDecisionRecord[]> { return await this.buddyGrowth.listInvitationDomainDecisions(appId, invitationId); } override async compareAndUpdateFrogSleepBuddyInvitationDomainDecision(input: { appId: string; invitationId: string; domain: FrogSleepBuddyInvitationDomainDecisionRecord["domain"]; expectedVersion: number; status: FrogSleepBuddyInvitationDomainDecisionRecord["status"]; decidedByUserId: string; decidedAt: string; idempotencyKeyHash: string; relationshipId?: string; terminalReason?: string; updatedAt: string }): Promise<FrogSleepBuddyInvitationDomainDecisionRecord | undefined> { return await this.buddyGrowth.compareAndUpdateInvitationDomainDecision(input); }
  override async ensureFrogSleepBuddyDomainSlot(input: { appId: string; userId: string; domain: FrogSleepBuddyDomainSlotRecord["domain"]; now: string }): Promise<FrogSleepBuddyDomainSlotRecord> { return await this.buddyGrowth.ensureDomainSlot(input); } override async findFrogSleepBuddyDomainSlot(appId: string, userId: string, domain: FrogSleepBuddyDomainSlotRecord["domain"]): Promise<FrogSleepBuddyDomainSlotRecord | undefined> { return await this.buddyGrowth.findDomainSlot(appId, userId, domain); }
  override async listFrogSleepBuddyDomainSlots(appId: string, userId: string): Promise<FrogSleepBuddyDomainSlotRecord[]> { return await this.buddyGrowth.listDomainSlots(appId, userId); } override async compareAndUpdateFrogSleepBuddyDomainSlot(input: { appId: string; userId: string; domain: FrogSleepBuddyDomainSlotRecord["domain"]; expectedVersion: number; state: FrogSleepBuddyDomainSlotRecord["state"]; relationshipId?: string; updatedAt: string }): Promise<FrogSleepBuddyDomainSlotRecord | undefined> { return await this.buddyGrowth.compareAndUpdateDomainSlot(input); }
  override async insertFrogSleepBuddyDomainRelationship(record: FrogSleepBuddyDomainRelationshipRecord): Promise<FrogSleepBuddyDomainRelationshipRecord> { return await this.buddyGrowth.insertDomainRelationship(record); } override async findFrogSleepBuddyDomainRelationship(appId: string, relationshipId: string): Promise<FrogSleepBuddyDomainRelationshipRecord | undefined> { return await this.buddyGrowth.findDomainRelationship(appId, relationshipId); } override async listCurrentFrogSleepBuddyDomainRelationships(appId: string, userId: string, domain: FrogSleepBuddyDomainRelationshipRecord["domain"], includeRevoked = false): Promise<FrogSleepBuddyDomainRelationshipRecord[]> { return await this.buddyGrowth.listCurrentDomainRelationships(appId, userId, domain, includeRevoked); }   override async compareAndUpdateFrogSleepBuddyDomainRelationship(input: { appId: string; id: string; expectedVersion: number; status: FrogSleepBuddyDomainRelationshipRecord["status"]; pausedByUserIds: string[]; revokedAt?: string; updatedAt: string }): Promise<FrogSleepBuddyDomainRelationshipRecord | undefined> { return await this.buddyGrowth.compareAndUpdateDomainRelationship(input); }
  override async insertFrogSleepBuddyGroup(record: FrogSleepBuddyGroupRecord): Promise<FrogSleepBuddyGroupRecord> { return await this.buddyGroups.insertGroup(record); } override async findFrogSleepBuddyGroup(appId: string, groupId: string): Promise<FrogSleepBuddyGroupRecord | undefined> { return await this.buddyGroups.findGroup(appId, groupId); } override async listFrogSleepBuddyGroupsForUser(appId: string, userId: string): Promise<FrogSleepBuddyGroupRecord[]> { return await this.buddyGroups.listGroupsForUser(appId, userId); } override async listFrogSleepBuddyGroupsForOwner(appId: string, ownerUserId: string): Promise<FrogSleepBuddyGroupRecord[]> { return await this.buddyGroups.listGroupsForOwner(appId, ownerUserId); } override async compareAndUpdateFrogSleepBuddyGroup(input: { appId: string; id: string; expectedVersion: number; status: FrogSleepBuddyGroupRecord["status"]; memberCount: number; sharingBaseline: string[]; dissolvedAt?: string; updatedAt: string; groupName?: string; groupDescription?: string; groupDescriptionSpecified?: boolean }): Promise<FrogSleepBuddyGroupRecord | undefined> { return await this.buddyGroups.compareAndUpdateGroup(input); }
  override async insertFrogSleepBuddyGroupMember(record: FrogSleepBuddyGroupMemberRecord): Promise<FrogSleepBuddyGroupMemberRecord> { return await this.buddyGroups.insertGroupMember(record); } override async findFrogSleepBuddyGroupMember(appId: string, groupId: string, userId: string): Promise<FrogSleepBuddyGroupMemberRecord | undefined> { return await this.buddyGroups.findGroupMember(appId, groupId, userId); } override async listFrogSleepBuddyGroupMembers(appId: string, groupId: string): Promise<FrogSleepBuddyGroupMemberRecord[]> { return await this.buddyGroups.listGroupMembers(appId, groupId); } override async compareAndUpdateFrogSleepBuddyGroupMember(input: { appId: string; groupId: string; userId: string; expectedVersion: number; role: FrogSleepBuddyGroupMemberRecord["role"]; status: FrogSleepBuddyGroupMemberRecord["status"]; leftAt?: string; updatedAt: string }): Promise<FrogSleepBuddyGroupMemberRecord | undefined> { return await this.buddyGroups.compareAndUpdateGroupMember(input); }
  override async insertFrogSleepBuddyGroupInvitation(record: FrogSleepBuddyGroupInvitationRecord): Promise<FrogSleepBuddyGroupInvitationRecord> { return await this.buddyGroups.insertGroupInvitation(record); } override async findFrogSleepBuddyGroupInvitation(appId: string, invitationId: string): Promise<FrogSleepBuddyGroupInvitationRecord | undefined> { return await this.buddyGroups.findGroupInvitation(appId, invitationId); } override async listFrogSleepBuddyGroupInvitations(appId: string, groupId: string): Promise<FrogSleepBuddyGroupInvitationRecord[]> { return await this.buddyGroups.listGroupInvitations(appId, groupId); } override async compareAndUpdateFrogSleepBuddyGroupInvitation(input: { appId: string; invitationId: string; expectedVersion: number; status: FrogSleepBuddyGroupInvitationRecord["status"]; respondedAt?: string; updatedAt: string }): Promise<FrogSleepBuddyGroupInvitationRecord | undefined> { return await this.buddyGroups.compareAndUpdateGroupInvitation(input); }
  override async upsertFrogSleepBuddyInvitationReceiptAttempt(record: FrogSleepBuddyInvitationReceiptAttemptRecord): Promise<FrogSleepBuddyInvitationReceiptAttemptRecord> { return await this.buddyGrowth.upsertInvitationReceiptAttempt(record); } override async findFrogSleepBuddyInvitationReceiptAttempt(appId: string, inviterUserId: string, recipientIdentityHash: string, domainsFingerprint: string): Promise<FrogSleepBuddyInvitationReceiptAttemptRecord | undefined> { return await this.buddyGrowth.findInvitationReceiptAttempt(appId, inviterUserId, recipientIdentityHash, domainsFingerprint); } override async findFrogSleepBuddyInvitationReceiptAttemptById(appId: string, inviterUserId: string, receiptId: string): Promise<FrogSleepBuddyInvitationReceiptAttemptRecord | undefined> { return await this.buddyGrowth.findInvitationReceiptAttemptById(appId, inviterUserId, receiptId); }
  override async enqueueFrogSleepBuddyNotificationOutbox(record: FrogSleepBuddyNotificationOutboxRecord): Promise<FrogSleepBuddyNotificationOutboxRecord> { return await this.buddyGrowth.enqueueNotification(record); }
  override async listReadyFrogSleepBuddyNotificationOutbox(nowIso: string, limit: number): Promise<FrogSleepBuddyNotificationOutboxRecord[]> { return await this.buddyGrowth.listReadyNotifications(nowIso, limit); }
  override async updateFrogSleepBuddyNotificationOutbox(id: string, patch: Partial<Pick<FrogSleepBuddyNotificationOutboxRecord, "status" | "attemptCount" | "processedAt" | "lastErrorCode" | "updatedAt">>): Promise<FrogSleepBuddyNotificationOutboxRecord | undefined> { return await this.buddyGrowth.updateNotificationOutbox(id, patch); }
  override async upsertFrogSleepBuddyNotification(record: FrogSleepBuddyNotificationRecord): Promise<FrogSleepBuddyNotificationRecord> { return await this.buddyGrowth.upsertNotification(record); }
  override async findFrogSleepBuddyNotification(appId: string, recipientUserId: string, notificationId: string): Promise<FrogSleepBuddyNotificationRecord | undefined> { return await this.buddyGrowth.findNotification(appId, recipientUserId, notificationId); }
  override async listFrogSleepBuddyNotifications(input: { appId: string; recipientUserId: string; limit: number; cursor?: string }): Promise<{ items: FrogSleepBuddyNotificationRecord[]; nextCursor?: string }> { return await this.buddyGrowth.listNotifications(input); }
  override async countUnreadFrogSleepBuddyNotifications(appId: string, recipientUserId: string): Promise<number> { return await this.buddyGrowth.countUnreadNotifications(appId, recipientUserId); }
  override async markFrogSleepBuddyNotificationRead(appId: string, recipientUserId: string, notificationId: string, readAt: string): Promise<FrogSleepBuddyNotificationRecord | undefined> { return await this.buddyGrowth.markNotificationRead(appId, recipientUserId, notificationId, readAt); }
  override async markAllFrogSleepBuddyNotificationsRead(appId: string, recipientUserId: string, readAt: string): Promise<number> { return await this.buddyGrowth.markAllNotificationsRead(appId, recipientUserId, readAt); }
  override async insertFrogSleepBuddyNotificationDelivery(record: FrogSleepBuddyNotificationDeliveryRecord): Promise<FrogSleepBuddyNotificationDeliveryRecord> { return await this.buddyGrowth.insertNotificationDelivery(record); }
  override async insertFailedEvent(record: FailedEventRecord): Promise<void> { await this.operationalRecords.insertFailedEvent(record); }
  override async listFailedEvents(appId?: string): Promise<FailedEventRecord[]> { return await this.operationalRecords.listFailedEvents(appId); }
  override async deleteFailedEvent(eventId: string): Promise<void> { await this.operationalRecords.deleteFailedEvent(eventId); }
  override async updateFailedEvent(eventId: string, patch: Pick<FailedEventRecord, "retryCount" | "errorMessage" | "nextRetryAt">): Promise<void> { await this.operationalRecords.updateFailedEvent(eventId, patch); }
  override async listClientLogUploadTasks(appId?: string): Promise<ClientLogUploadTaskRecord[]> { return await this.operationalRecords.listClientLogUploadTasks(appId); }
  override async findClientLogUploadTask(taskId: string): Promise<ClientLogUploadTaskRecord | undefined> { return await this.operationalRecords.findClientLogUploadTask(taskId); }
  override async insertClientLogUploadTask(record: ClientLogUploadTaskRecord): Promise<void> { await this.operationalRecords.insertClientLogUploadTask(record); }
  override async updateClientLogUploadTask(taskId: string, patch: Partial<Pick<ClientLogUploadTaskRecord, "status" | "did" | "claimToken" | "claimExpireAt" | "uploadedAt" | "uploadedFileName" | "uploadedFilePath" | "uploadedFileSizeBytes" | "uploadedLineCount" | "failedAt" | "failureReason">>): Promise<void> { await this.operationalRecords.updateClientLogUploadTask(taskId, patch); }
  override async insertClientLogUpload(record: ClientLogUploadRecord): Promise<void> { await this.operationalRecords.insertClientLogUpload(record); }
  override async insertClientLogLines(records: ClientLogLineRecord[]): Promise<void> { await this.operationalRecords.insertClientLogLines(records); }
  override async insertContentSafetyCheckRecord(record: ContentSafetyCheckRecord): Promise<void> { await this.operationalRecords.insertContentSafetyCheckRecord(record); }
  override async listContentSafetyCheckRecords(filter: { createdAtFromIso?: string; createdAtToIso?: string; appId?: string; source?: ContentSafetyCheckRecord["source"]; method?: ContentSafetyCheckRecord["method"]; taskType?: string; decision?: ContentSafetyCheckRecord["decision"]; limit?: number } = {}): Promise<ContentSafetyCheckRecord[]> { return await this.operationalRecords.listContentSafetyCheckRecords(filter); }
  override async deleteContentSafetyCheckRecordsCreatedBefore(cutoffIso: string): Promise<number> { return await this.operationalRecords.deleteContentSafetyCheckRecordsCreatedBefore(cutoffIso); }

  // BodyLog Admin Check-in Methods
  override async getBodyLogCheckinDashboard(input: { appId: string; fromDate: string; toDate: string; timezone: string }) { return await this.bodyLogAdmin.getBodyLogCheckinDashboard(input); }
  override async listBodyLogCheckinUserDates(input: { appId: string; fromDate: string; toDate: string }) { return await this.bodyLogAdmin.listBodyLogCheckinUserDates(input); }
  override async searchBodyLogCheckinRecords(input: { appId: string; userId?: string; groupId?: string; fromDate?: string; toDate?: string; page: number; limit: number }) { return await this.bodyLogAdmin.searchBodyLogCheckinRecords(input); }
  override async listBodyLogGroupHealth(input: { appId: string; status?: string; health?: "active" | "stale" | "dead"; fromDate: string; toDate: string; page: number; limit: number }) { return await this.bodyLogAdmin.listBodyLogGroupHealth(input); }
  override async listBodyLogGroupMemberContributions(input: { groupId: string; fromDate: string; toDate: string }) { return await this.bodyLogAdmin.listBodyLogGroupMemberContributions(input); }
  override async listBodyLogHabitUsage(input: { appId: string; fromDate: string; toDate: string }) { return await this.bodyLogAdmin.listBodyLogHabitUsage(input); }
  override async listBodyLogHabitTemplates(appId: string) { return await this.bodyLogAdmin.listBodyLogHabitTemplates(appId); }
  override async findBodyLogHabitTemplate(appId: string, id: string) { return await this.bodyLogAdmin.findBodyLogHabitTemplate(appId, id); }
  override async findBodyLogHabitTemplateByKey(appId: string, key: string) { return await this.bodyLogAdmin.findBodyLogHabitTemplateByKey(appId, key); }
  override async insertBodyLogHabitTemplate(record: { id: string; appId: string; templateKey: string; category: string; names: Record<string, string>; icon: string | null; defaultTargetCount: number; sortOrder: number; status: "active" | "archived"; createdAt: string; updatedAt: string }) { return await this.bodyLogAdmin.insertBodyLogHabitTemplate(record); }
  override async updateBodyLogHabitTemplate(record: { id: string; appId: string; templateKey: string; category: string; names: Record<string, string>; icon: string | null; defaultTargetCount: number; sortOrder: number; status: "active" | "archived"; createdAt: string; updatedAt: string }) { return await this.bodyLogAdmin.updateBodyLogHabitTemplate(record); }
  override async deleteBodyLogHabitTemplate(appId: string, id: string) { return await this.bodyLogAdmin.deleteBodyLogHabitTemplate(appId, id); }

  private async initialize(): Promise<void> {
    if (this.initialized) return;
    await this.withExclusiveSession(async () => {
      await seedPostgresDefaults(this.seed, {
        query: async (sql, values = []) => await this.query(sql, values),
        insertUser: async (record) => await this.insertUser(record),
        insertAppUser: async (record) => await this.insertAppUser(record),
        insertSmsVerificationRecord: async (record) =>
          await this.insertSmsVerificationRecord(record),
      });
    });
    this.initialized = true;
  }
  private async listRolePermissions(): Promise<RolePermissionRecord[]> { return await this.rbac.listRolePermissions(); }
  private async query(sql: string, values: unknown[] = []) {
    const client = this.sessionContext.getStore();
    if (client) return await client.query(sql, values);
    return await this.pool.query(sql, values);
  }
}
