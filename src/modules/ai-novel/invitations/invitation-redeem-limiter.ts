import type { KVManager } from "../../../infrastructure/kv/kv-manager.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import type { BillingEnvironment } from "../../billing/billing-environment.ts";

const scope = "ainovel.invitation.redeem";

export class InvitationCooldownError extends ApplicationError {
  constructor(readonly retryAfterSeconds: number) {
    super(429, "INVITATION_COOLDOWN", "Wait before trying another invite code.", undefined,
      { "Retry-After": String(retryAfterSeconds) });
  }
}

export class InvitationRedeemLimiter {
  constructor(private readonly kv: KVManager, private readonly now: () => number = Date.now) {}

  async admit(environment: BillingEnvironment, userId: string, seconds: number) {
    const key = `${environment}:${userId}`;
    const expiresAt = this.now() + seconds * 1000;
    if (await this.kv.applyAtomic(scope, {
      compare: [{ key, value: null }],
      set: [{ key, value: String(expiresAt), ttlSeconds: seconds }],
    })) return;

    const activeUntil = Number(await this.kv.getString(scope, key) ?? expiresAt);
    throw new InvitationCooldownError(Math.max(1, Math.ceil((activeUntil - this.now()) / 1000)));
  }
}
