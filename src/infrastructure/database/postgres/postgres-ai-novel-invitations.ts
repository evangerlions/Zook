import { randomInt } from "node:crypto";
import type { PoolClient } from "pg";
import type { BillingEnvironment } from "../../../modules/billing/billing-environment.ts";
import { ApplicationError } from "../../../shared/errors.ts";
import type { InvitationConfig } from "../../../modules/ai-novel/invitations/invitation-config.ts";
import type { InvitationStore } from "../../../modules/ai-novel/invitations/invitation-store.ts";

import { invitationReport } from "./postgres-invitation-admin.ts";
import type { InvitationReportQuery, PromotionInput } from "../../../modules/ai-novel/invitations/invitation-admin.ts";

const alphabet = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
function generateCode() {
  return Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
}
type Environment = BillingEnvironment;
type Redemption = { id: string; inviter: string | null };
type GrantKind = "promotion" | "starter" | "invite" | "chapter" | "milestone";

export class PostgresAiNovelInvitationStore implements InvitationStore {
  constructor(private readonly connect: () => Promise<PoolClient>) {}

  report(environment: Environment, query: InvitationReportQuery) {
    return this.transaction(client => invitationReport(client, environment, query));
  }

  async createPromotion(environment: Environment, input: PromotionInput, actor: string) {
    return this.transaction(async client => {
      for (let attempt = 0; attempt < 12; attempt++) {
        const code = generateCode();
        const result = await client.query(`
          INSERT INTO zook_ai_novel_invite_codes (environment,code,points,max_uses,note,created_by)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
        [environment, code, input.points, input.maxUses, input.note, actor]);
        if (result.rowCount) return code;
      }
      throw new ApplicationError(503, "INVITATION_UNAVAILABLE", "A code could not be assigned.");
    });
  }

  async revokePromotion(environment: Environment, code: string, actor: string) {
    await this.transaction(async client => {
      const result = await client.query(`
        UPDATE zook_ai_novel_invite_codes SET revoked_at=now(), revoked_by=$3
        WHERE environment=$1 AND code=$2 AND user_id IS NULL AND revoked_at IS NULL AND uses<max_uses`,
      [environment, code, actor]);
      if (!result.rowCount) throw new ApplicationError(409, "INVITATION_UNAVAILABLE", "No uses available to revoke.");
    });
  }

  async status(environment: Environment, userId: string, canShare: boolean) {
    return this.transaction(async client => {
      if (canShare) await this.ensureCode(client, environment, userId);
      const result = await client.query<{
        code: string | null; tasks: number; prompt_dismissed: boolean; redeemed: boolean; earned: string; paid_points: Partial<Record<number, number>>; starter_points?: string; invite_points?: string;
      }>(`
        SELECT CASE WHEN $3 THEN codes.code END AS code,
          COALESCE(codes.tasks, 0) AS tasks, COALESCE(codes.prompt_dismissed, false) AS prompt_dismissed,
          redemption.id IS NOT NULL AS redeemed,
          (SELECT points FROM zook_ai_novel_invite_grants WHERE environment=$1 AND id=redemption.id::text||':starter') AS starter_points,
          (SELECT points FROM zook_ai_novel_invite_grants WHERE environment=$1 AND id=redemption.id::text||':invite') AS invite_points,
          COALESCE((SELECT sum(points) FROM zook_ai_novel_invite_grants
            WHERE environment=$1 AND recipient=$2 AND kind NOT IN ('starter','promotion') AND delivered_at IS NOT NULL), 0) AS earned,
          COALESCE((SELECT jsonb_object_agg(milestone, points) FROM zook_ai_novel_invite_grants
            WHERE environment=$1 AND recipient=$2 AND kind='milestone' AND delivered_at IS NOT NULL), '{}'::jsonb) AS paid_points
        FROM (SELECT $1::text AS environment, $2::text AS user_id) account
        LEFT JOIN zook_ai_novel_invite_codes codes ON codes.environment=account.environment AND codes.user_id=account.user_id
        LEFT JOIN zook_ai_novel_invite_redemptions redemption ON redemption.environment=account.environment AND redemption.invitee=account.user_id`,
      [environment, userId, canShare]);
      const row = result.rows[0];
      return { code: row.code, completedTasks: row.tasks, promptDismissed: row.prompt_dismissed,
        redeemed: row.redeemed, redeemedNewUserPoints: row.starter_points == null ? undefined : Number(row.starter_points),
        redeemedInviterPoints: row.invite_points == null ? undefined : Number(row.invite_points), earnedPoints: Number(row.earned), paidPointsByTaskCount: row.paid_points };
    });
  }

  async history(environment: Environment, userId: string) {
    return this.transaction(async client => {
      const result = await client.query<{ code: string | null; points: string; redeemed_at: Date }>(`
        SELECT records.code, records.redeemed_at, g.points
        FROM (
          SELECT c.code, r.redeemed_at, r.id::text || ':starter' AS grant_id
          FROM zook_ai_novel_invite_redemptions r
          LEFT JOIN zook_ai_novel_invite_codes c ON c.environment=r.environment AND c.user_id=r.inviter
          WHERE r.environment=$1 AND r.invitee=$2
          UNION ALL
          SELECT code, redeemed_at, id::text || ':promotion'
          FROM zook_ai_novel_promotion_redemptions WHERE environment=$1 AND recipient=$2
        ) records
        JOIN zook_ai_novel_invite_grants g ON g.environment=$1 AND g.id=records.grant_id
        WHERE g.recipient=$2 AND g.delivered_at IS NOT NULL
        ORDER BY records.redeemed_at DESC, records.grant_id`, [environment, userId]);
      return result.rows.map(row => ({
        code: row.code, points: Number(row.points), redeemedAt: row.redeemed_at.toISOString(),
      }));
    });
  }

  async dismiss(environment: Environment, userId: string) {
    await this.transaction(async client => {
      await this.ensureCode(client, environment, userId);
      await client.query("UPDATE zook_ai_novel_invite_codes SET prompt_dismissed=true WHERE environment=$1 AND user_id=$2", [environment, userId]);
    });
  }

  async redeem(environment: Environment, userId: string, code: string, config: InvitationConfig) {
    return this.transaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`ai-novel-invite:${environment}:${userId}`]);
      const promotion = await client.query(`
        SELECT 1 FROM zook_ai_novel_invite_codes WHERE environment=$1 AND code=$2 AND user_id IS NULL`,
      [environment, code]);
      if (promotion.rowCount) return this.redeemPromotion(client, environment, userId, code);
      const previous = await client.query<Redemption>(`
        SELECT id,inviter FROM zook_ai_novel_invite_redemptions WHERE environment=$1 AND invitee=$2`, [environment, userId]);
      const invite = await client.query<{ user_id: string }>(`
        SELECT codes.user_id FROM zook_ai_novel_invite_codes codes
        JOIN zook_app_users app ON app.user_id=codes.user_id AND app.app_id='ai_novel' AND app.status='ACTIVE'
        WHERE codes.environment=$1 AND codes.code=$2`, [environment, code]);
      const inviter = invite.rows[0]?.user_id;
      if (previous.rows[0]) {
        if (inviter && previous.rows[0].inviter === inviter) return false;
        throw new ApplicationError(409, "INVITATION_ALREADY_REDEEMED", "An invitation was already redeemed.");
      }
      if (!inviter || inviter === userId) {
        throw new ApplicationError(400, "INVITATION_INVALID_CODE", "This invite code cannot be used.");
      }
      const result = await client.query<{ id: string }>(`
        INSERT INTO zook_ai_novel_invite_redemptions (environment,invitee,inviter)
        SELECT $1,$2,$3 FROM zook_app_users WHERE app_id='ai_novel' AND user_id=$2 AND status='ACTIVE' AND joined_at >= $4
          AND joined_at > clock_timestamp() - interval '168 hours' AND joined_at <= clock_timestamp()
        RETURNING id`, [environment, userId, inviter, config.eligibleFrom]);
      const id = result.rows[0]?.id;
      if (!id) {
        const expired = await client.query(`
          SELECT 1 FROM zook_app_users WHERE app_id='ai_novel' AND user_id=$1
            AND joined_at <= clock_timestamp() - interval '168 hours'`, [userId]);
        if (expired.rowCount) throw new ApplicationError(403, "INVITATION_EXPIRED", "Friend codes are valid for seven days after signup.");
        throw new ApplicationError(403, "INVITATION_INELIGIBLE", "This account cannot redeem an invite code.");
      }
      await this.grant(client, environment, userId, userId, `${id}:starter`, "starter", config.newUserPoints);
      await this.grant(client, environment, userId, inviter, `${id}:invite`, "invite", config.inviterRedeemPoints);
      await this.advance(client, environment, userId, inviter, config);
      return true;
    });
  }

  private async redeemPromotion(client: PoolClient, environment: Environment, userId: string, code: string) {
    // The account lock above serializes retries. This UPDATE also serializes the last use with revocation.
    const duplicate = await client.query(`
      SELECT 1 FROM zook_ai_novel_promotion_redemptions WHERE environment=$1 AND code=$2 AND recipient=$3`,
    [environment, code, userId]);
    if (duplicate.rowCount) throw new ApplicationError(409, "INVITATION_ALREADY_REDEEMED", "Code already redeemed.");
    const updated = await client.query(`
      UPDATE zook_ai_novel_invite_codes SET uses=uses+1 WHERE environment=$1 AND code=$2
        AND user_id IS NULL AND revoked_at IS NULL AND uses<max_uses
        AND EXISTS (SELECT 1 FROM zook_app_users WHERE user_id=$3 AND app_id='ai_novel' AND status='ACTIVE')
      RETURNING points`, [environment, code, userId]);
    if (!updated.rowCount) throw new ApplicationError(400, "INVITATION_INVALID_CODE", "This invite code cannot be used.");
    const promotionPoints = Number(updated.rows[0].points);
    const redemption = await client.query(`
      INSERT INTO zook_ai_novel_promotion_redemptions(environment,code,recipient) VALUES ($1,$2,$3) RETURNING id`,
    [environment, code, userId]);
    await this.grant(client, environment, userId, userId, redemption.rows[0].id + ":promotion", "promotion", promotionPoints);
    return { promotionPoints };
  }

  async qualify(environment: Environment, userId: string, requestStartedAt: Date, config: InvitationConfig) {
    return this.transaction(async client => {
      const result = await client.query<Redemption>(`
        UPDATE zook_ai_novel_invite_redemptions AS redemption SET qualified_at=now()
        WHERE environment=$1 AND invitee=$2 AND qualified_at IS NULL AND redeemed_at <= $3
          AND EXISTS (SELECT 1 FROM zook_app_users WHERE app_id='ai_novel' AND user_id=redemption.inviter AND status='ACTIVE')
        RETURNING id,inviter`, [environment, userId, requestStartedAt]);
      const row = result.rows[0];
      if (!row?.inviter) return false;
      await this.grant(client, environment, userId, row.inviter, `${row.id}:chapter`, "chapter", config.inviterChapterPoints);
      await this.advance(client, environment, userId, row.inviter, config);
      return true;
    });
  }

  async pending(environment: Environment, userId: string) {
    return this.transaction(async client => {
      const result = await client.query<{ id: string; recipient: string; points: string }>(`
        SELECT id,recipient,points FROM zook_ai_novel_invite_grants
        WHERE environment=$1 AND delivered_at IS NULL AND (source_user=$2 OR recipient=$2)
        ORDER BY id`, [environment, userId]);
      return result.rows.map(row => ({ ...row, points: Number(row.points) }));
    });
  }

  async delivered(environment: Environment, grantId: string) {
    await this.transaction(async client => {
      await client.query(`
        UPDATE zook_ai_novel_invite_grants SET delivered_at=now()
        WHERE environment=$1 AND id=$2 AND delivered_at IS NULL`, [environment, grantId]);
    });
  }

  private async ensureCode(client: PoolClient, environment: Environment, userId: string) {
    for (let attempt = 0; attempt < 12; attempt++) {
      const code = generateCode();
      await client.query(`
        INSERT INTO zook_ai_novel_invite_codes (environment,user_id,code)
        VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [environment, userId, code]);
      const result = await client.query("SELECT 1 FROM zook_ai_novel_invite_codes WHERE environment=$1 AND user_id=$2", [environment, userId]);
      if (result.rowCount) return;
    }
    throw new ApplicationError(503, "INVITATION_UNAVAILABLE", "An invite code could not be assigned.");
  }

  private async advance(client: PoolClient, environment: Environment, source: string, inviter: string, config: InvitationConfig) {
    const result = await client.query<{ tasks: number }>(`
      UPDATE zook_ai_novel_invite_codes SET tasks=tasks+1 WHERE environment=$1 AND user_id=$2 RETURNING tasks`, [environment, inviter]);
    const tasks = result.rows[0].tasks;
    for (const milestone of config.milestones) {
      if (milestone.tasks > tasks) break;
      await this.grant(client, environment, source, inviter,
        `milestone:${inviter}:${milestone.tasks}`, "milestone", milestone.points, milestone.tasks);
    }
  }

  private async grant(client: PoolClient, environment: Environment, source: string, recipient: string, id: string, kind: GrantKind, points: number, milestone?: number) {
    await client.query(`
      INSERT INTO zook_ai_novel_invite_grants (environment,id,source_user,recipient,kind,points,milestone)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (environment,id) DO NOTHING`,
    [environment, id, source, recipient, kind, points, milestone ?? null]);
  }

  private async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.connect();
    try {
      await client.query("BEGIN");
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
