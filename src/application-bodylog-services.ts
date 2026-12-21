import { forbidden } from "./shared/errors.ts";
import { BodyLogRewardLedger } from "./modules/bodylog/bodylog-reward-ledger.ts";
import { BodyLogRetentionService } from "./modules/bodylog/bodylog-retention.service.ts";
import type { ApplicationDatabase } from "./infrastructure/database/application-database.ts";
import type { StructuredLogger } from "./infrastructure/logging/pino-logger.module.ts";
import { resolveBodyLogStores } from "./application-bodylog-stores.ts";
import { BodyLogProfileService } from "./modules/bodylog/bodylog-profile.service.ts";
import { BodyLogSocialService } from "./modules/bodylog/bodylog-social.service.ts";
import { BodyLogLeaderboardService } from "./modules/bodylog/bodylog-leaderboard.service.ts";
import { BodyLogInvitationService } from "./modules/bodylog/bodylog-invitation.service.ts";
import { BodyLogChallengeService } from "./modules/bodylog/bodylog-challenge.service.ts";
import { BodyLogBuddyService } from "./modules/bodylog/bodylog-buddy.service.ts";
import { BodyLogGroupService } from "./modules/bodylog/bodylog-group.service.ts";
import { BodyLogWorkerService } from "./modules/bodylog/bodylog-worker.service.ts";
import { BodyLogGrowthService } from "./modules/bodylog/bodylog-growth.service.ts";
import { BodyLogNotificationService } from "./modules/bodylog/bodylog-notification.service.ts";
import { BodyLogFeatureFlagService } from "./modules/bodylog/bodylog-feature-flag.service.ts";
import { BodyLogAdminService } from "./modules/bodylog/bodylog-admin.service.ts";
import type { ContentSafetyService } from "./services/content-safety.service.ts";
import type { NotificationService } from "./services/notification.service.ts";
import { SubscriptionService } from "./services/subscription.service.ts";
import { BodyLogPurchaseVerificationService } from "./modules/bodylog/bodylog-purchase-verification.service.ts";
import { BodyLogStorePurchaseVerifier } from "./modules/bodylog/bodylog-store-purchase-verifier.ts";
import { withBodyLogExecution } from "./modules/bodylog/bodylog-execution.ts";

/**
 * Builds all BodyLog module services. Store-backed domains (buddy/group/
 * growth/notification/feature-flag/subscription) receive narrow store ports
 * resolved by resolveBodyLogStores; the rest keep the full database.
 * Mirrors createFrogSleepWorkerServices so application-factory stays lean.
 */
export function createBodyLogServices(input: {
  database: ApplicationDatabase;
  contentSafetyService: ContentSafetyService;
  notificationService?: NotificationService;
  logger: StructuredLogger;
}) {
  const { database, contentSafetyService, notificationService, logger } = input;
  const stores = resolveBodyLogStores(database);
  const execute = <T>(operation: () => Promise<T>) => database.withTransaction(operation);
  const bodyLogProfileService = new BodyLogProfileService(database, contentSafetyService);
  const bodyLogSocialService = withBodyLogExecution(new BodyLogSocialService(database, bodyLogProfileService), execute);
  const bodyLogLeaderboardService = withBodyLogExecution(new BodyLogLeaderboardService(database, bodyLogProfileService), execute);
  const ledger = new BodyLogRewardLedger(stores.retention, stores.subscription);
  const bodyLogInvitationService = withBodyLogExecution(new BodyLogInvitationService(database, stores.growth, ledger), execute);
  const bodyLogRetentionService = withBodyLogExecution(new BodyLogRetentionService(database, stores.growth, ledger, bodyLogInvitationService, stores.retention), execute);
  const bodyLogChallengeService = withBodyLogExecution(new BodyLogChallengeService(database, bodyLogProfileService), execute);
  const bodyLogGrowthService = withBodyLogExecution(new BodyLogGrowthService(stores.growth, bodyLogRetentionService), execute);
  const bodyLogNotificationService = withBodyLogExecution(new BodyLogNotificationService(stores.notification), execute);
  const bodyLogFeatureFlagService = new BodyLogFeatureFlagService(stores.flags);
  const bodyLogAdminService = new BodyLogAdminService(stores.admin, stores.flags, bodyLogRetentionService,
    (appId, userId, work) => database.withAppUserDataTransaction(appId, userId, work));
  const subscriptionService = new SubscriptionService(stores.subscription, ledger);
  const purchaseVerificationService = new BodyLogPurchaseVerificationService(stores.subscription, new BodyLogStorePurchaseVerifier(),
    (userId, subscriptionId, write) => database.withAppUserDataTransaction("bodylog", userId, async () => {
      const member = await database.findAppUser("bodylog", userId);
      if (member?.status !== "ACTIVE") forbidden("AUTH_APP_SCOPE_MISMATCH", "Inactive subscription owner.");
      return database.withResourceTransaction(["bodylog:purchase:" + subscriptionId], write);
    }));
  const bodyLogBuddyService = withBodyLogExecution(new BodyLogBuddyService(stores.buddy, database, notificationService, subscriptionService, purchaseVerificationService), execute,
    (userId, operation) => database.withResourceTransaction(["bodylog:encourage:" + userId], operation));
  const bodyLogGroupService = withBodyLogExecution(new BodyLogGroupService(stores.group, database, notificationService, subscriptionService), execute);
  const bodyLogWorkerService = new BodyLogWorkerService(stores.jobs, bodyLogBuddyService, bodyLogGroupService, logger);
  return {
    bodyLogRetentionService,
    bodyLogProfileService,
    bodyLogSocialService,
    bodyLogLeaderboardService,
    bodyLogInvitationService,
    bodyLogChallengeService,
    bodyLogBuddyService,
    bodyLogGroupService,
    bodyLogWorkerService,
    bodyLogGrowthService,
    bodyLogNotificationService,
    bodyLogFeatureFlagService,
    bodyLogAdminService,
  };
}
