import { AuthIdentityDirectory } from "../auth/identity/auth-identity-directory.ts";
import { forbidden, unauthorized } from "../../shared/errors.ts";
import { ApplicationDatabase } from "../../infrastructure/database/application-database.ts";
import type { AuthenticatedUserProfile, UserRecord } from "../../shared/types.ts";
import { serializeUserProfile } from "./user-profile-serialization.ts";

/**
 * UserService centralizes account lookup and cross-app user status checks.
 */
export class UserService {
  constructor(private readonly database: ApplicationDatabase) {}

  async findByAccount(account: string) {
    return await this.database.findUserByAccount(account);
  }

  async findByPhone(phone: string) {
    return await this.database.findUserByPhone(phone);
  }

  async getById(userId: string) {
    const user = await this.database.findUserById(userId);
    if (!user) {
      unauthorized("AUTH_INVALID_CREDENTIAL", "The account does not exist.");
    }

    if (user.status === "BLOCKED") {
      forbidden("AUTH_USER_BLOCKED", "The user is blocked across all apps.");
    }

    return user;
  }

  async getProfile(userId: string, appId?: string, identitySchemaVersion?: string): Promise<AuthenticatedUserProfile> {
    if (appId === "lighttick") {
      const user = await this.getById(userId);
      const bindings = await this.database.authIdentityStore.listBindings(appId, userId);
      return this.toProfile({ ...user,
        email: bindings.find(row => row.kind === "email")?.subject ?? user.email,
        phone: bindings.find(row => row.kind === "phone")?.subject ?? user.phone,
      });
    }
    if (appId !== "ai_novel") return this.toProfile(await this.getById(userId));
    const profile = await this.database.withAppUserDataTransaction(appId, userId, async () => {
      const user = await this.getById(userId);
      const profile = this.toProfile(user);
      const directory = new AuthIdentityDirectory(this.database);
      const bindings = await directory.bindings(appId, userId);
      const email = bindings.find(row => row.kind === "email")?.subject;
      const phone = bindings.find(row => row.kind === "phone")?.subject;
      return { ...profile, email, phone,
        name: email?.split("@")[0] || phone || bindings.find(row => row.displayName)?.displayName || user.id,
        accountSecurity: await directory.security(appId, user),
      };
    });
    return serializeUserProfile(profile, identitySchemaVersion);
  }

  private toProfile(user: UserRecord): AuthenticatedUserProfile {
    return {
      id: user.id,
      name: this.deriveName(user),
      email: user.email,
      phone: user.phone,
      avatarUrl: null,
      hasPassword: this.hasPassword(user),
    };
  }

  private hasPassword(user: UserRecord): boolean {
    return user.passwordAlgo !== "email-code-only" && user.passwordAlgo !== "sms-code-only";
  }

  private deriveName(user: UserRecord): string {
    const emailName = user.email?.split("@")[0]?.trim();
    if (emailName) {
      return emailName;
    }

    const phoneName = user.phone?.trim();
    if (phoneName) {
      return phoneName;
    }

    return user.id;
  }
}
