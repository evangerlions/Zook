import type { AuthIdentityDirectory } from "../../auth/identity/auth-identity-directory.ts";
import type { InvitationRedeemLimiter } from "./invitation-redeem-limiter.ts";
import type { StructuredLogger } from "../../../infrastructure/logging/pino-logger.module.ts";
import type { ApplicationDatabase } from "../../../infrastructure/database/application-database.ts";
import type { VersionedAppConfigService } from "../../../services/versioned-app-config.service.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import { billingEnvironment } from "../../billing/billing-environment.ts";
import type { AiNovelCreditsService } from "../credits/ai-novel-credits.service.ts";
import { parseInvitationConfig, type InvitationConfig } from "./invitation-config.ts";
import type { InvitationStore } from "./invitation-store.ts";

export class AiNovelInvitationService {
  constructor(
    private readonly database: Pick<ApplicationDatabase, "findAppUser" | "authIdentityStore">,
    private readonly store: InvitationStore,
    private readonly appConfig: Pick<VersionedAppConfigService, "getValue">,
    private readonly credits: Pick<AiNovelCreditsService, "grant">,
    private readonly identities: Pick<AuthIdentityDirectory, "bindings">,
    private readonly redeemLimiter: InvitationRedeemLimiter,
    private readonly logger?: StructuredLogger,
  ) {}

  async status(userId: string) {
    const config = await this.config();
    if (!config.enabled) return { enabled: false as const };
    await this.deliver(userId).catch(error => {
      this.logger?.warn("AINovel pending invitation rewards could not be settled", { error });
    });
    return this.readStatus(userId, config);
  }

  private async readStatus(userId: string, config: InvitationConfig) {
    const environment = billingEnvironment();
    const access = await this.contactAccess(userId);
    const status = await this.store.status(environment, userId, access.canShare);
    const eligible = access.account?.status === "ACTIVE" && !status.redeemed &&
      Date.parse(access.account.joinedAt) >= Date.parse(config.eligibleFrom!) &&
      Date.now() - Date.parse(access.account.joinedAt) < 7 * 86400_000;
    const canRedeem = eligible && access.canShare;
    return {
      enabled: true as const,
      code: status.code,
      canRedeem,
      canRedeemPromotion: access.canShare,
      showSignupPrompt: eligible && (access.canShare || access.requiredBinding !== null) && !status.promptDismissed,
      requiredBinding: access.requiredBinding,
      redeemCooldownSeconds: config.redeemCooldownSeconds,
      completedTasks: status.completedTasks,
      earnedPoints: status.earnedPoints,
      milestones: config.milestones.map(({ tasks, points }) => {
        const paid = status.paidPointsByTaskCount[tasks];
        return { tasks, points: paid ?? points, earned: paid !== undefined };
      }),
      newUserPoints: config.newUserPoints,
      inviterRedeemPoints: config.inviterRedeemPoints,
      inviterChapterPoints: config.inviterChapterPoints,
      redeemed: status.redeemed,
      redeemedNewUserPoints: status.redeemedNewUserPoints,
      redeemedInviterPoints: status.redeemedInviterPoints,
    };
  }

  async history(userId: string) {
    return this.store.history(billingEnvironment(), userId);
  }

  async dismiss(userId: string) {
    if ((await this.config()).enabled) await this.store.dismiss(billingEnvironment(), userId);
  }

  async redeem(userId: string, rawCode: unknown) {
    const config = await this.config();
    if (!config.enabled) throw new ApplicationError(403, "INVITATION_UNAVAILABLE", "Invitations are unavailable.");
    const access = await this.contactAccess(userId);
    if (!access.canShare) throw new ApplicationError(403, "INVITATION_BINDING_REQUIRED", "Link the required sign-in method to use invitations.");
    await this.redeemLimiter.admit(billingEnvironment(), userId, config.redeemCooldownSeconds);
    const code = typeof rawCode === "string" ? rawCode.trim().toUpperCase() : "";
    if (!/^[A-Z0-9]{6}$/.test(code)) throw new ApplicationError(400, "INVITATION_INVALID_CODE", "This invite code cannot be used.");
    const inserted = await this.store.redeem(billingEnvironment(), userId, code, config);
    this.logger?.info(inserted ? "AINovel invitation redeemed" : "AINovel invitation replayed");
    await this.deliver(userId);
    const status = await this.readStatus(userId, config);
    return typeof inserted === "object" ? { ...status, ...inserted } : status;
  }

  async recordChapterSuccess(scene: string, userId: string | undefined, startedAt: Date, signal?: AbortSignal) {
    if (scene !== "chapter_draft" || !userId || signal?.aborted) return;
    try {
      const config = await this.config();
      if (!config.enabled || signal?.aborted) return;
      const inserted = await this.store.qualify(billingEnvironment(), userId, startedAt, config);
      if (!inserted) return;
      this.logger?.info("AINovel invitation chapter task completed");
      await this.deliver(userId);
    } catch (error) {
      this.logger?.warn("AINovel invitation chapter reward could not be settled", { error });
    }
  }

  private async contactAccess(userId: string) {
    const account = await this.database.findAppUser("ai_novel", userId);
    if (account?.status !== "ACTIVE" || account.accountRegion === "UNKNOWN") {
      return { account, canShare: false, requiredBinding: null };
    }
    const kind = account.accountRegion === "CN" ? "phone" : "email";
    const { authIdentityStore } = this.database;
    const bindings = await authIdentityStore.getAccount("ai_novel", userId)
      ? await authIdentityStore.listBindings("ai_novel", userId)
      : await this.identities.bindings("ai_novel", userId);
    const canShare = bindings.some(binding => binding.kind === kind && binding.status === "bound");
    return { account, canShare, requiredBinding: canShare ? null : kind };
  }

  private async config() {
    return parseInvitationConfig(await this.appConfig.getValue("ai_novel", "admin.delivery_config"));
  }

  private async deliver(userId: string) {
    const environment = billingEnvironment();
    const failures: unknown[] = [];
    for (const grant of await this.store.pending(environment, userId)) {
      try {
        // The grant ID survives retries and a crash before acknowledgement.
        await this.credits.grant(grant.recipient, `invitation:${grant.id}`, grant.points);
        await this.store.delivered(environment, grant.id);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw failures[0];
  }
}
