import { AuthIdentityDirectory } from "./identity/auth-identity-directory.ts";
import { ApplicationDatabase } from "../../infrastructure/database/application-database.ts";
import { KVManager } from "../../infrastructure/kv/kv-manager.ts";
import {
  badRequest,
  conflict,
  forbidden,
  unauthorized,
} from "../../shared/errors.ts";
import type {
  AccountDeletionResult,
  AppRecord,
  AuthContext,
  AuthSession,
  ChangePasswordCommand,
  ClientType,
  EmailLoginCodeCommand,
  EmailLoginCommand,
  LoginCommand,
  LogoutCommand,
  OneClickLoginCommand,
  PasswordSmsCodeCommand,
  PasswordEmailCodeCommand,
  RefreshCommand,
  RegisterBySmsCommand,
  RegisterCommand,
  RegisterEmailCodeCommand,
  RegisterEmailCodeResult,
  RegisterSmsCodeCommand,
  ResetPasswordCommand,
  ResetPasswordBySmsCommand,
  SetPasswordCommand,
  SmsLoginCodeCommand,
  SmsLoginCommand,
  UserRecord,
} from "../../shared/types.ts";
import { createOpaqueToken, randomNumericCode, sha256 } from "../../shared/utils.ts";
import { CommonAuthRateLimitConfigService } from "../../services/common-auth-rate-limit-config.service.ts";
import { RefreshTokenStore } from "../../services/refresh-token-store.ts";
import { CommonTestAccountService } from "../../services/common-test-account.service.ts";
import type { RegistrationEmailSender } from "../../services/tencent-ses-registration-email.service.ts";
import type { SmsVerificationSender } from "../../services/tencent-sms-verification.service.ts";
import { SmsVerificationRecordService } from "../../services/sms-verification-record.service.ts";
import { AppRegistryService } from "../app-registry/app-registry.service.ts";
import { UserService } from "../user/user.service.ts";
import { PasswordHasher } from "./password-hasher.ts";
import { TokenService } from "./token.service.ts";
import { AuthEmailFlow } from "./auth-email-flow.ts";
import { AuthSmsFlow } from "./auth-sms-flow.ts";
import { AuthSessionManager } from "./auth-session-manager.ts";
import { AuthVerificationLimiter } from "./auth-verification-limiter.ts";

interface LoginFailureState {
  count: number;
  windowStartedAt: number;
  lockedUntil?: number;
}

/**
 * AuthService implements the document's shared-account, password-only, bearer-only auth workflow.
 */
export class AuthService {
  private readonly loginFailureScope = "auth.login-failures";
  private readonly reauthenticationScope = "auth.reauthentication";
  private readonly verificationLimiter: AuthVerificationLimiter;
  private readonly sessionManager: AuthSessionManager;
  private readonly emailFlow: AuthEmailFlow;
  private readonly smsFlow: AuthSmsFlow;
  private readonly failureWindowMs = 15 * 60 * 1000;
  private readonly maxFailedAttempts = 10;
  private readonly lockDurationMs = 15 * 60 * 1000;

  constructor(
    private readonly database: ApplicationDatabase,
    private readonly kvManager: KVManager,
    private readonly userService: UserService,
    private readonly appRegistryService: AppRegistryService,
    private readonly passwordHasher: PasswordHasher,
    private readonly tokenService: TokenService,
    private readonly refreshTokenStore: RefreshTokenStore,
    private readonly commonAuthRateLimitConfigService: CommonAuthRateLimitConfigService,
    private readonly registrationEmailSender: RegistrationEmailSender,
    private readonly smsVerificationSender: SmsVerificationSender,
    private readonly smsVerificationRecordService: SmsVerificationRecordService,
    private readonly commonTestAccountService: CommonTestAccountService,
    private readonly registrationCodeGenerator: () => string = () =>
      randomNumericCode(6),
    private readonly secureRefreshCookie = false,
    private readonly refreshCookieSameSite: "Lax" | "None" | "Strict" = "Lax",
    private readonly publicSmsTestBypassEnabled = false,
  ) {
    this.verificationLimiter = new AuthVerificationLimiter(
      kvManager,
      commonAuthRateLimitConfigService,
    );
    this.sessionManager = new AuthSessionManager(
      database,
      kvManager,
      userService,
      appRegistryService,
      tokenService,
      refreshTokenStore,
      secureRefreshCookie,
      refreshCookieSameSite,
    );
    this.emailFlow = new AuthEmailFlow(
      database,
      appRegistryService,
      passwordHasher,
      registrationEmailSender,
      this.verificationLimiter,
      this.sessionManager,
      registrationCodeGenerator,
    );
    this.smsFlow = new AuthSmsFlow(
      database,
      appRegistryService,
      passwordHasher,
      smsVerificationSender,
      smsVerificationRecordService,
      commonTestAccountService,
      this.verificationLimiter,
      async (userId, appId, now) =>
        await this.sessionManager.issueSession(userId, appId, now),
      registrationCodeGenerator,
      publicSmsTestBypassEnabled,
    );
  }

  async login(command: LoginCommand, now = new Date()): Promise<AuthSession> {
    const normalizedAccount = command.account.trim().toLowerCase();
    return this.database.withResourceTransaction(["identity:" + sha256(normalizedAccount)], async () => {
      await this.assertNotLocked(normalizedAccount, now);

      const user = await new AuthIdentityDirectory(this.database).find(command.appId, normalizedAccount.includes("@") ? "email" : "phone", normalizedAccount);
      if (!user) {
        await this.registerFailure(normalizedAccount, now);
        unauthorized(
          "AUTH_ACCOUNT_NOT_FOUND",
          "The account does not exist.",
        );
      }

      return this.database.withResourceTransaction(["credential:" + user.id], async () => {
        const current = await this.database.findUserById(user.id);
        if (!current) unauthorized("AUTH_INVALID_CREDENTIAL", "Account or password is invalid.");
        if (this.isPasswordNotSet(current)) {
          await this.registerFailure(normalizedAccount, now);
          unauthorized(
            "AUTH_PASSWORD_NOT_SET",
            "No password is set. Please sign in with a verification code.",
          );
        }

        if (!this.verifyPassword(current, command.password)) {
          await this.registerFailure(normalizedAccount, now);
          unauthorized(
            "AUTH_INVALID_CREDENTIAL",
            "Account or password is invalid.",
          );
        }

        if (current.status === "BLOCKED") {
          forbidden("AUTH_USER_BLOCKED", "The user is blocked across all apps.");
        }

        await this.clearFailureState(normalizedAccount);
        const app = await this.appRegistryService.getAppOrThrow(command.appId);
        await this.appRegistryService.ensureMembership(app.id, user.id, now, true);

        return this.sessionManager.issueSession(user.id, app.id, now);
      });
    });
  }

  async registerEmailCode(
    command: RegisterEmailCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    return await this.emailFlow.registerEmailCode(command, now);
  }

  async loginEmailCode(
    command: EmailLoginCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    return await this.emailFlow.loginEmailCode(command, now);
  }

  async emailChangeCode(
    command: EmailLoginCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    return await this.emailFlow.emailChangeCode(command, now);
  }

  async register(
    command: RegisterCommand,
    now = new Date(),
  ): Promise<AuthSession> {
    return await this.emailFlow.register(command, now);
  }

  async loginWithEmailCode(
    command: EmailLoginCommand,
    now = new Date(),
  ): Promise<{ session: AuthSession; autoCreatedUser: boolean }> {
    return await this.emailFlow.loginWithEmailCode(command, now);
  }

  async verifyEmailLoginCode(
    command: EmailLoginCommand,
    now = new Date(),
  ): Promise<void> {
    await this.emailFlow.verifyEmailLoginCode(command, now);
  }

  async verifyEmailChangeCode(
    command: EmailLoginCommand,
    now = new Date(),
  ): Promise<void> {
    await this.emailFlow.verifyEmailChangeCode(command, now);
  }

  async registerSmsCode(
    command: RegisterSmsCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    return await this.smsFlow.registerSmsCode(command, now);
  }

  async registerWithSms(
    command: RegisterBySmsCommand,
    now = new Date(),
  ): Promise<AuthSession> {
    return await this.smsFlow.registerWithSms(command, now);
  }

  async loginSmsCode(
    command: SmsLoginCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    return await this.smsFlow.loginSmsCode(command, now);
  }

  async loginWithSmsCode(
    command: SmsLoginCommand,
    now = new Date(),
  ): Promise<{ session: AuthSession; autoCreatedUser: boolean }> {
    return await this.smsFlow.loginWithSmsCode(command, now);
  }

  async loginWithOneClickPhone(
    command: OneClickLoginCommand,
    now = new Date(),
  ): Promise<{ session: AuthSession; autoCreatedUser: boolean }> {
    return await this.smsFlow.loginWithOneClickPhone(command, now);
  }

  async refresh(
    command: RefreshCommand,
    now = new Date(),
  ): Promise<AuthSession> {
    return await this.sessionManager.refresh(command, now);
  }

  async refreshWithPayload<T>(command: RefreshCommand, prepare: (session: AuthSession) => Promise<T>, now = new Date()) {
    let payload!: T;
    const session = await this.sessionManager.refresh(command, now, async candidate => { payload = await prepare(candidate); });
    return { session, payload };
  }

  async logout(
    command: LogoutCommand,
    auth: AuthContext,
    now = new Date(),
  ): Promise<number> {
    return await this.sessionManager.logout(command, auth, now);
  }

  async deleteCurrentAppAccount(
    command: {
      appId: string;
      userId: string;
      confirmation: string;
    },
    now = new Date(),
  ): Promise<AccountDeletionResult> {
    return await this.sessionManager.deleteCurrentAppAccount(command, now);
  }

  buildRefreshCookie(
    refreshToken: string,
    clientType: ClientType,
  ): string | undefined {
    return this.sessionManager.buildRefreshCookie(refreshToken, clientType);
  }

  buildClearRefreshCookie(): string {
    return this.sessionManager.buildClearRefreshCookie();
  }

  async revokeIssuedSession(refreshToken: string): Promise<boolean> {
    return this.sessionManager.revokeIssuedSession(refreshToken);
  }

  async revokeAllSessions(appId: string, userId: string, now = new Date()): Promise<number> {
    return this.sessionManager.revokeAllSessions(appId, userId, now);
  }

  async issueReauthenticationProof(appId: string, userId: string, currentPassword: string, now = new Date()) {
    await this.appRegistryService.getAppOrThrow(appId);
    await this.appRegistryService.ensureExistingMembership(appId, userId);
    const user = await this.userService.getById(userId);
    if (!this.verifyPassword(user, currentPassword))
      unauthorized("AUTH_INVALID_CREDENTIAL", "Account or password is invalid.");
    const token = createOpaqueToken("reauth"); const expiresAt = new Date(now.getTime() + 5 * 60_000);
    await this.kvManager.setJson(this.reauthenticationScope, `proof:${sha256(token)}`,
      { appId, userId, expiresAt: expiresAt.toISOString() }, 5 * 60);
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async consumeReauthenticationProof(appId: string, userId: string, token: string, now = new Date()): Promise<void> {
    const hash = sha256(token);
    const proof = await this.kvManager.getJson<{ appId: string; userId: string; expiresAt: string }>(
      this.reauthenticationScope, `proof:${hash}`);
    if (!proof || proof.appId !== appId || proof.userId !== userId || new Date(proof.expiresAt) <= now)
      unauthorized("LIGHTTICK_REAUTH_REQUIRED", "Recent reauthentication is required.");
    const claimed = await this.kvManager.setStringIfAbsent(this.reauthenticationScope,
      `consumed:${hash}`, now.toISOString(), Math.max(1, Math.ceil((new Date(proof.expiresAt).getTime() - now.getTime()) / 1_000)));
    if (!claimed) unauthorized("LIGHTTICK_REAUTH_REQUIRED", "Reauthentication proof was already used.");
    await this.kvManager.delete(this.reauthenticationScope, `proof:${hash}`);
  }

  async issueSession(
    userId: string,
    appId: string,
    now = new Date(),
  ): Promise<AuthSession> {
    return this.sessionManager.issueSession(userId, appId, now);
  }

  async sendPasswordCode(
    command: PasswordEmailCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    return await this.emailFlow.sendPasswordCode(command, now);
  }

  async sendPasswordSmsCode(
    command: PasswordSmsCodeCommand,
    now = new Date(),
  ): Promise<RegisterEmailCodeResult> {
    return await this.smsFlow.sendPasswordSmsCode(command, now);
  }

  async resetPassword(
    command: ResetPasswordCommand,
    now = new Date(),
  ): Promise<AuthSession> {
    return await this.emailFlow.resetPassword(command, now);
  }

  async resetPasswordBySms(
    command: ResetPasswordBySmsCommand,
    now = new Date(),
  ): Promise<AuthSession> {
    return await this.smsFlow.resetPasswordBySms(command, now);
  }

  async changePassword(
    command: ChangePasswordCommand,
    now = new Date(),
  ): Promise<AuthSession> {
    return this.database.withResourceTransaction(["credential:" + command.userId], async () => {
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const user = await this.userService.getById(command.userId);
      await this.appRegistryService.ensureExistingMembership(app.id, user.id);

      if (!this.passwordHasher.validateStrength(command.newPassword)) {
        badRequest(
          "REQ_INVALID_BODY",
          "Password must be 8-64 characters and include both letters and numbers.",
        );
      }

      if (!this.canVerifyPassword(user)) {
        badRequest(
          "REQ_INVALID_BODY",
          "This account does not have a password yet. Use the password reset flow instead.",
        );
      }

      if (!this.verifyPassword(user, command.currentPassword)) {
        unauthorized(
          "AUTH_INVALID_CREDENTIAL",
          "Account or password is invalid.",
        );
      }

      await this.database.updateUserPassword(
        user.id,
        this.passwordHasher.hash(command.newPassword),
        this.passwordHasher.algorithm,
      );

      return this.sessionManager.issueSession(user.id, app.id, now);
    });
  }

  async setPassword(
    command: SetPasswordCommand,
    now = new Date(),
  ): Promise<AuthSession> {
    return this.database.withResourceTransaction(["credential:" + command.userId], async () => {
      const app = await this.appRegistryService.getAppOrThrow(command.appId);
      const user = await this.userService.getById(command.userId);
      await this.appRegistryService.ensureExistingMembership(app.id, user.id);

      if (!this.passwordHasher.validateStrength(command.password)) {
        badRequest(
          "REQ_INVALID_BODY",
          "Password must be 8-64 characters and include both letters and numbers.",
        );
      }

      if (
        user.passwordAlgo !== "email-code-only" &&
        user.passwordAlgo !== "sms-code-only"
      ) {
        conflict(
          "AUTH_PASSWORD_ALREADY_SET",
          "This account already has a password. Use the change password flow.",
        );
      }

      await this.database.updateUserPassword(
        user.id,
        this.passwordHasher.hash(command.password),
        this.passwordHasher.algorithm,
      );

      return this.sessionManager.issueSession(user.id, app.id, now);
    });
  }

  getAccessTokenVersion(userId: string, appId: string): Promise<number> {
    return this.sessionManager.getAccessTokenVersion(userId, appId);
  }

  async assertAccessTokenActive(auth: AuthContext): Promise<void> {
    await this.sessionManager.assertAccessTokenActive(auth);
  }

  private async assertNotLocked(
    account: string,
    now = new Date(),
  ): Promise<void> {
    const state = await this.getFailureState(account);
    if (!state?.lockedUntil) {
      return;
    }

    if (state.lockedUntil > now.getTime()) {
      forbidden(
        "AUTH_LOGIN_TEMPORARILY_LOCKED",
        "Too many failed logins. Please retry after the lock window.",
      );
    }

    await this.clearFailureState(account);
  }

  private async registerFailure(
    account: string,
    now = new Date(),
  ): Promise<void> {
    const previous = await this.getFailureState(account);
    const currentTime = now.getTime();

    if (
      !previous ||
      currentTime - previous.windowStartedAt > this.failureWindowMs
    ) {
      await this.setFailureState(account, {
        count: 1,
        windowStartedAt: currentTime,
      });
      return;
    }

    const nextState: LoginFailureState = {
      count: previous.count + 1,
      windowStartedAt: previous.windowStartedAt,
      lockedUntil: previous.lockedUntil,
    };

    if (nextState.count >= this.maxFailedAttempts) {
      nextState.lockedUntil = currentTime + this.lockDurationMs;
      nextState.count = 0;
      nextState.windowStartedAt = currentTime;
    }

    await this.setFailureState(account, nextState);
  }

  private async getFailureState(
    account: string,
  ): Promise<LoginFailureState | undefined> {
    return this.kvManager.getJson<LoginFailureState>(
      this.loginFailureScope,
      this.buildFailureKey(account),
    );
  }

  private async setFailureState(
    account: string,
    state: LoginFailureState,
  ): Promise<void> {
    await this.kvManager.setJson(
      this.loginFailureScope,
      this.buildFailureKey(account),
      state,
    );
  }

  private async clearFailureState(account: string): Promise<void> {
    await this.kvManager.delete(
      this.loginFailureScope,
      this.buildFailureKey(account),
    );
  }

  private buildFailureKey(account: string): string {
    return sha256(account.trim().toLowerCase());
  }

  private canVerifyPassword(user: UserRecord): boolean {
    return this.passwordHasher.canVerify(user.passwordAlgo);
  }

  private isPasswordNotSet(user: UserRecord): boolean {
    return (
      user.passwordAlgo === "email-code-only" ||
      user.passwordAlgo === "sms-code-only"
    );
  }

  private verifyPassword(user: UserRecord, password: string): boolean {
    return (
      this.canVerifyPassword(user) &&
      this.passwordHasher.verify(password, user.passwordHash)
    );
  }

}
