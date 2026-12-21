import { AuthIdentityDirectory } from "./identity/auth-identity-directory.ts";
import { normalizeAuthEmail } from "./identity/auth-identity-normalization.ts";
import { prepareEmailCodeDelivery, type EmailCodeDeliveryInput } from "./auth-email-delivery.ts";
import { ApplicationDatabase } from "../../infrastructure/database/application-database.ts";
import { BodyLogInvitationService } from "../bodylog/bodylog-invitation.service.ts";
import { BODYLOG_APP_ID } from "../bodylog/bodylog-profile.types.ts";
import {
  badRequest,
  conflict,
  forbidden,
  tooManyRequests,
  unauthorized,
} from "../../shared/errors.ts";
import type {
  AuthSession,
  EmailLoginCodeCommand,
  EmailLoginCommand,
  PasswordEmailCodeCommand,
  RegisterCommand,
  RegisterEmailCodeCommand,
  RegisterEmailCodeResult,
  ResetPasswordCommand,
} from "../../shared/types.ts";
import {
  createOpaqueToken,
  randomId,
  sha256,
  timingSafeHexCompare,
} from "../../shared/utils.ts";
import type { RegistrationEmailSender } from "../../services/tencent-ses-registration-email.service.ts";
import { AppRegistryService } from "../app-registry/app-registry.service.ts";
import { DevelopmentPasswordHasher } from "./password-hasher.ts";
import { AuthSessionManager } from "./auth-session-manager.ts";
import {
  AuthVerificationLimiter,
  type AuthRateLimitRuntimeConfig,
} from "./auth-verification-limiter.ts";
import {
  findLocalEmailLoginTestAccount,
  matchLocalEmailLoginTestAccount,
} from "./local-email-login-test-accounts.ts";

export class AuthEmailFlow {
  private get identities() { return new AuthIdentityDirectory(this.database); }
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly appRegistryService: AppRegistryService,
    private readonly passwordHasher: DevelopmentPasswordHasher,
    private readonly registrationEmailSender: RegistrationEmailSender,
    private readonly verificationLimiter: AuthVerificationLimiter,
    private readonly sessionManager: AuthSessionManager,
    private readonly registrationCodeGenerator: () => string,
  ) {}

  async registerEmailCode(
    command: RegisterEmailCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    const deliver = await this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const rateLimit = await this.verificationLimiter.getRuntimeConfig();
      const app = await this.assertSelfRegistrationAllowed(command.appId);
      const email = this.normalizeEmail(command.email);
      const ipAddress = this.normalizeIpAddress(command.ipAddress);
      await this.verificationLimiter.consumeRegistrationCodeLimits(
        app.id,
        email,
        ipAddress,
        rateLimit,
        now,
      );
      return await this.issueEmailCode({
        app,
        email,
        cacheKey: this.verificationLimiter.buildRegistrationCodeKey(app.id, email),
        command,
        rateLimit,
        now,
      });
    });
    return await deliver();
  }

  async loginEmailCode(
    command: EmailLoginCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    const deliver = await this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const rateLimit = await this.verificationLimiter.getRuntimeConfig();
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const email = this.normalizeEmail(command.email);
      const ipAddress = this.normalizeIpAddress(command.ipAddress);
      await this.verificationLimiter.consumeEmailLoginCodeLimits(
        app.id,
        email,
        ipAddress,
        rateLimit,
        now,
      );
      if (findLocalEmailLoginTestAccount(email, ipAddress)) {
        return async () => this.buildAcceptedResult(rateLimit);
      }
      return await this.issueEmailCode({
        app,
        email,
        cacheKey: this.verificationLimiter.buildEmailLoginCodeKey(app.id, email),
        command,
        rateLimit,
        now,
      });
    });
    return await deliver();
  }

  async emailChangeCode(
    command: EmailLoginCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    const deliver = await this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const rateLimit = await this.verificationLimiter.getRuntimeConfig();
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const email = this.normalizeEmail(command.email);
      const ipAddress = this.normalizeIpAddress(command.ipAddress);
      await this.verificationLimiter.consumeEmailChangeCodeLimits(
        app.id,
        email,
        ipAddress,
        rateLimit,
        now,
      );
      return await this.issueEmailCode({
        app,
        email,
        cacheKey: this.verificationLimiter.buildEmailChangeCodeKey(app.id, email),
        command,
        rateLimit,
        now,
      });
    });
    return await deliver();
  }

  async register(command: RegisterCommand, now = new Date()): Promise<AuthSession> {
    return this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const userId = randomId("user");
      return await this.database.withNewUserTransaction(userId, () => this.completeRegistration(command, userId, now));
    });
  }

  private async completeRegistration(command: RegisterCommand, userId: string, now: Date): Promise<AuthSession> {
    const rateLimit = await this.verificationLimiter.getRuntimeConfig();
    const app = await this.assertSelfRegistrationAllowed(command.appId);
    const email = this.normalizeEmail(command.email);
    const ipAddress = this.normalizeIpAddress(command.ipAddress);
    await this.verificationLimiter.consumeRegistrationLimits(
      app.id,
      email,
      ipAddress,
      rateLimit,
      now,
    );
    this.assertPasswordStrength(command.password);
    const cacheKey = this.verificationLimiter.buildRegistrationCodeKey(app.id, email);
    await this.assertEmailCodeValid({
      cacheKey,
      code: command.emailCode,
      maxFailedCodeAttempts: rateLimit.maxFailedCodeAttempts,
      now,
      label: "Email",
      consume: false,
    });
    await this.identities.resolveVerified({ appId: app.id, kind: "email", subject: email,
      registry: this.appRegistryService, hasher: this.passwordHasher, now, password: command.password, userId, mode: "register" });
    const session = await this.sessionManager.issueSession(userId, app.id, now);
    await this.verificationLimiter.deleteVerificationCodeEntry(cacheKey);
    return session;
  }

  async loginWithEmailCode(
    command: EmailLoginCommand,
    now = new Date(),
  ): Promise<{ session: AuthSession; autoCreatedUser: boolean }> {
    return this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const rateLimit = await this.verificationLimiter.getRuntimeConfig();
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const email = this.normalizeEmail(command.email);
      const ipAddress = this.normalizeIpAddress(command.ipAddress);
      const emailCode = command.emailCode.trim();
      if (!emailCode) {
        unauthorized(
          "AUTH_VERIFICATION_CODE_REQUIRED",
          "Email verification code is required.",
        );
      }
      const localTestAccount = matchLocalEmailLoginTestAccount(
        email,
        emailCode,
        ipAddress,
      );
      if (!localTestAccount) {
        await this.verificationLimiter.consumeEmailLoginLimits(
          app.id,
          email,
          ipAddress,
          rateLimit,
          now,
        );
        await this.assertEmailCodeValid({
          cacheKey: this.verificationLimiter.buildEmailLoginCodeKey(app.id, email),
          code: emailCode,
          maxFailedCodeAttempts: rateLimit.maxFailedCodeAttempts,
          now,
          label: "Email",
        });
      }
      const { user, autoCreatedUser } = await this.identities.resolveVerified({
        appId: app.id, kind: "email", subject: email, registry: this.appRegistryService,
        hasher: this.passwordHasher, now,
      });
      if (localTestAccount?.accountRegion) {
        await this.appRegistryService.finalizeAccountRegion(
          app.id,
          user.id,
          localTestAccount.accountRegion,
          true,
        );
      }

      // 如果是新注册用户且有邀请码/令牌，绑定邀请关系
      if (autoCreatedUser && command.inviteCode && app.id === BODYLOG_APP_ID) {
        try {
          const invitationService = new BodyLogInvitationService(this.database);
          const inviteValue = command.inviteCode.trim();
          // 根据长度分流：6 位为邀请码，长字符串为令牌
          if (inviteValue.length === 6) {
            await invitationService.attributeByCode(user.id, {
              code: inviteValue,
              installId: command.ipAddress,
            });
          } else if (inviteValue.length >= 8) {
            await invitationService.attribute(user.id, {
              token: inviteValue,
              installId: command.ipAddress,
            });
          }
        } catch {
          // 邀请绑定失败不阻塞登录流程
        }
      }

      return {
        session: await this.sessionManager.issueSession(user.id, app.id, now),
        autoCreatedUser,
      };
    });
  }

  async verifyEmailLoginCode(
    command: EmailLoginCommand,
    now = new Date(),
  ): Promise<void> {
    return this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const rateLimit = await this.verificationLimiter.getRuntimeConfig();
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const email = this.normalizeEmail(command.email);
      const ipAddress = this.normalizeIpAddress(command.ipAddress);
      await this.verificationLimiter.consumeEmailLoginLimits(
        app.id,
        email,
        ipAddress,
        rateLimit,
        now,
      );
      await this.assertEmailCodeValid({
        cacheKey: this.verificationLimiter.buildEmailLoginCodeKey(app.id, email),
        code: command.emailCode,
        maxFailedCodeAttempts: rateLimit.maxFailedCodeAttempts,
        now,
        label: "Email",
      });
    });
  }

  async verifyEmailChangeCode(
    command: EmailLoginCommand,
    now = new Date(),
  ): Promise<void> {
    return this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const rateLimit = await this.verificationLimiter.getRuntimeConfig();
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const email = this.normalizeEmail(command.email);
      const ipAddress = this.normalizeIpAddress(command.ipAddress);
      await this.verificationLimiter.consumeEmailChangeLimits(
        app.id,
        email,
        ipAddress,
        rateLimit,
        now,
      );
      await this.assertEmailCodeValid({
        cacheKey: this.verificationLimiter.buildEmailChangeCodeKey(app.id, email),
        code: command.emailCode,
        maxFailedCodeAttempts: rateLimit.maxFailedCodeAttempts,
        now,
        label: "Email",
      });
    });
  }

  async sendPasswordCode(
    command: PasswordEmailCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    const deliver = await this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const rateLimit = await this.verificationLimiter.getRuntimeConfig();
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const email = this.normalizeEmail(command.email);
      const ipAddress = this.normalizeIpAddress(command.ipAddress);
      await this.verificationLimiter.consumePasswordCodeLimits(
        app.id,
        email,
        ipAddress,
        rateLimit,
        now,
      );
      const cacheKey = this.verificationLimiter.buildPasswordResetCodeKey(app.id, email);
      await this.assertResendCooldown(cacheKey, rateLimit, now);
      const user = await this.identities.find(app.id, "email", email);
      if (
        !user ||
        user.status === "BLOCKED" ||
        !(await this.canUsePasswordFlow(app.id, user.id))
      ) {
        return async () => this.buildAcceptedResult(rateLimit);
      }
      return await this.issueEmailCode({
        app,
        email,
        cacheKey,
        command,
        rateLimit,
        now,
      });
    });
    return await deliver();
  }

  async resetPassword(
    command: ResetPasswordCommand,
    now = new Date(),
  ): Promise<AuthSession> {
    return this.database.withResourceTransaction(["identity:" + sha256(this.normalizeEmail(command.email))], async () => {
      const rateLimit = await this.verificationLimiter.getRuntimeConfig();
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const email = this.normalizeEmail(command.email);
      const ipAddress = this.normalizeIpAddress(command.ipAddress);
      await this.verificationLimiter.consumePasswordResetLimits(
        app.id,
        email,
        ipAddress,
        rateLimit,
        now,
      );
      this.assertPasswordStrength(command.password);
      await this.assertEmailCodeValid({
        cacheKey: this.verificationLimiter.buildPasswordResetCodeKey(app.id, email),
        code: command.emailCode,
        maxFailedCodeAttempts: rateLimit.maxFailedCodeAttempts,
        now,
        label: "Email",
      });
      const user = await this.identities.find(app.id, "email", email);
      if (
        !user ||
        user.status === "BLOCKED" ||
        !(await this.canUsePasswordFlow(app.id, user.id))
      ) {
        unauthorized(
          "AUTH_VERIFICATION_CODE_INVALID",
          "Email verification code is invalid or expired.",
        );
      }
      return this.database.withResourceTransaction(["credential:" + user.id], async () => {
        const current = await this.identities.find(app.id, "email", email);
        if (current?.id !== user.id || current.status !== "ACTIVE" || !await this.canUsePasswordFlow(app.id, user.id))
          unauthorized("AUTH_VERIFICATION_CODE_INVALID", "Verification is no longer valid.");
        await this.database.updateUserPassword(
          user.id,
          this.passwordHasher.hash(command.password),
          this.passwordHasher.algorithm,
        );
        await this.appRegistryService.ensureMembership(app.id, user.id, now);
        return await this.sessionManager.issueSession(user.id, app.id, now);
      });
    });
  }

  private async issueEmailCode(input: EmailCodeDeliveryInput): Promise<() => Promise<RegisterEmailCodeResult>> {
    return await prepareEmailCodeDelivery(input, {
      database: this.database, registry: this.appRegistryService,
      sender: this.registrationEmailSender, limiter: this.verificationLimiter,
    }, this.createVerificationCode());
  }

  private async assertEmailCodeValid(input: {
    cacheKey: string;
    code: string;
    maxFailedCodeAttempts: number;
    now: Date;
    label: "Email";
    consume?: boolean;
  }): Promise<void> {
    const emailCode = input.code.trim();
    if (!emailCode) {
      unauthorized(
        "AUTH_VERIFICATION_CODE_REQUIRED",
        `${input.label} verification code is required.`,
      );
    }
    const cachedCode = await this.verificationLimiter.getVerificationCodeEntry(input.cacheKey, input.now);
    if (!cachedCode || new Date(cachedCode.expiresAt) <= input.now) {
      await this.verificationLimiter.deleteVerificationCodeEntry(input.cacheKey);
      unauthorized(
        "AUTH_VERIFICATION_CODE_INVALID",
        `${input.label} verification code is invalid or expired.`,
      );
    }
    if (cachedCode.failedAttempts >= input.maxFailedCodeAttempts) {
      await this.verificationLimiter.deleteVerificationCodeEntry(input.cacheKey);
      unauthorized(
        "AUTH_VERIFICATION_CODE_INVALID",
        `${input.label} verification code is invalid or expired.`,
      );
    }
    if (!timingSafeHexCompare(sha256(emailCode), cachedCode.codeHash)) {
      await this.verificationLimiter.recordFailedCodeAttempt(
        input.cacheKey,
        cachedCode,
        input.maxFailedCodeAttempts,
        input.now,
      );
      unauthorized(
        "AUTH_VERIFICATION_CODE_INVALID",
        `${input.label} verification code is invalid or expired.`,
      );
    }
    if (input.consume !== false) {
      await this.verificationLimiter.deleteVerificationCodeEntry(input.cacheKey);
    }
  }

  private async assertResendCooldown(
    cacheKey: string,
    rateLimit: AuthRateLimitRuntimeConfig,
    now: Date,
  ): Promise<void> {
    const existingCode = await this.verificationLimiter.getVerificationCodeEntry(cacheKey, now);
    if (
      existingCode &&
      now.getTime() - new Date(existingCode.sentAt).getTime() <
        rateLimit.resendCooldownMs
    ) {
      tooManyRequests(
        "AUTH_RATE_LIMITED",
        "Request rate is too high. Please retry later.",
      );
    }
  }

  private async canUsePasswordFlow(appId: string, userId: string): Promise<boolean> {
    const membership = await this.database.findAppUser(appId, userId);
    if (membership) {
      return membership.status === "ACTIVE";
    }
    return (
      (await this.appRegistryService.getAppOrThrow(appId)).joinMode === "AUTO"
    );
  }

  private async assertSelfRegistrationAllowed(appId: string) {
    const app = await this.appRegistryService.getAppOrThrow(appId);
    if (app.joinMode !== "AUTO") {
      forbidden(
        "APP_JOIN_INVITE_REQUIRED",
        "This app requires an invite to join.",
      );
    }
    return app;
  }

  private normalizeEmail(email: string): string {
    return normalizeAuthEmail(email);
  }

  private normalizeIpAddress(ipAddress?: string): string {
    const normalized = ipAddress?.trim();
    return normalized ? normalized : "unknown";
  }

  private createVerificationCode(): string {
    const rawCode = this.registrationCodeGenerator();
    if (!/^\d{6}$/.test(rawCode)) {
      throw new Error(
        "Registration code generator must return a 6-digit numeric string.",
      );
    }
    return rawCode;
  }

  private buildAcceptedResult(
    rateLimit: AuthRateLimitRuntimeConfig,
  ): RegisterEmailCodeResult {
    return {
      accepted: true,
      cooldownSeconds: Math.floor(rateLimit.resendCooldownMs / 1000),
      expiresInSeconds: Math.floor(rateLimit.verificationCodeTtlMs / 1000),
    };
  }

  private assertPasswordStrength(password: string): void {
    if (!this.passwordHasher.validateStrength(password)) {
      badRequest(
        "REQ_INVALID_BODY",
        "Password must be 8-64 characters and include both letters and numbers.",
      );
    }
  }
}
