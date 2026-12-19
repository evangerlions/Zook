import type { PoolClient } from "pg";
import type { BillingEnvironment } from "../../../modules/billing/billing-environment.ts";
import type { CodeReport, InvitationReportQuery } from "../../../modules/ai-novel/invitations/invitation-admin.ts";

export async function invitationReport(
  client: PoolClient,
  environment: BillingEnvironment,
  { type, search, offset, availableOnly = false }: InvitationReportQuery,
): Promise<CodeReport> {
  const result = await client.query(
    `
    WITH codes AS (
      SELECT code, user_id AS owner, created_at AS "createdAt", created_by AS "createdBy",
        max_uses AS "maxUses", points, note, revoked_at AS "revokedAt", revoked_by AS "revokedBy",
        CASE WHEN user_id IS NULL THEN uses ELSE COALESCE(r.used,0) END AS uses,
        COALESCE(r.qualified,0) AS qualified
      FROM zook_ai_novel_invite_codes c
      LEFT JOIN (
        SELECT inviter, count(*) AS used, count(qualified_at) AS qualified
        FROM zook_ai_novel_invite_redemptions WHERE environment=$1 AND NOT $2 GROUP BY inviter
      ) r ON r.inviter=c.user_id
      WHERE c.environment=$1 AND (c.user_id IS NULL)=$2
        AND (NOT $5 OR (c.revoked_at IS NULL AND c.uses < c.max_uses))
        AND ($3='' OR strpos(code,upper($3))>0 OR user_id=$3 OR strpos(lower(note),lower($3))>0)
    ), page AS (
      SELECT * FROM codes ORDER BY "createdAt" DESC NULLS LAST, code LIMIT 25 OFFSET $4
    )
    SELECT json_build_object('total',count(*),'used',count(*) FILTER (WHERE uses>0),
      'uses',COALESCE(sum(uses),0),'qualified',COALESCE(sum(qualified),0),
      'remaining',COALESCE(sum("maxUses"-uses) FILTER (WHERE "revokedAt" IS NULL),0)) AS summary,
      COALESCE((SELECT json_agg(page ORDER BY "createdAt" DESC NULLS LAST,code) FROM page),'[]') AS items
    FROM codes`,
    [environment, type === "promotion", search, offset, availableOnly],
  );
  return { environment, ...result.rows[0] };
}
