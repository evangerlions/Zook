import {LIGHTTICK_OWNED_TABLES} from "./postgres-lighttick-owned-tables.ts";
import { deletePostgresFrogSleepBuddyUserData } from "./postgres-frogsleep-user-delete.ts";

type QueryFn = (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;

const FROGSLEEP_USER_RUNTIME_TABLES = [
  "zook_frogsleep_sleep_invites",
  "zook_frogsleep_sleep_relationships",
  "zook_frogsleep_guardianship_preferences",
  "zook_frogsleep_sleep_sessions",
  "zook_frogsleep_sleep_events",
  "zook_frogsleep_sleep_summaries",
  "zook_frogsleep_night_recaps",
  "zook_frogsleep_focus_profiles",
  "zook_frogsleep_focus_relationships",
  "zook_frogsleep_focus_invites",
  "zook_frogsleep_focus_sessions",
  "zook_frogsleep_focus_shared_moments",
  "zook_frogsleep_focus_messages",
  "zook_frogsleep_focus_milestones",
  "zook_frogsleep_focus_match_feedback",
  "zook_frogsleep_buddy_shares",
  "zook_frogsleep_buddy_interactions",
  "zook_frogsleep_buddy_joint_activities",
  "zook_frogsleep_buddy_joint_goals",
  "zook_frogsleep_buddy_goal_contributions",
  "zook_frogsleep_buddy_milestones",
  "zook_frogsleep_buddy_weekly_reports",
  "zook_frogsleep_sleep_report_snapshots",
  "zook_frogsleep_progress_snapshots",
  "zook_frogsleep_entitlement_records",
] as const;

export async function deletePostgresAppUserRuntimeData(
  query: QueryFn,
  appId: string,
  userId: string,
): Promise<void> {
  await query("DELETE FROM zook_auth_identity_changes WHERE app_id=$1 AND user_id=$2", [appId, userId]);
  if (appId === "ai_novel") {
    await query("DELETE FROM zook_ainovel_sync_accounts WHERE owner = ANY($1::text[])",
      [["CN", "GLOBAL", "UNKNOWN"].map(region => JSON.stringify([region,userId]))]);
    await query("DELETE FROM sync_storage_usage WHERE region IN ('CN','GLOBAL','UNKNOWN') AND uid=$1", [userId]);
  }
  if (appId === 'bodylog') {
    for (const table of ['zook_bodylog_retention_documents', 'bodylog_growth_daily_aggregates', 'bodylog_seven_day_plans', 'bodylog_daily_aggregates', 'bodylog_notification_preferences', 'bodylog_push_devices']) {
      await query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
    }
  }
  await query('DELETE FROM zook_user_subscriptions WHERE app_id = $1 AND user_id = $2', [appId, userId]);
  await query(`UPDATE zook_bodylog_group_daily_records SET
    completed_user_ids = completed_user_ids - $2,
    completed_count = jsonb_array_length(completed_user_ids - $2),
    completion_rate = 100.0 * jsonb_array_length(completed_user_ids - $2) / GREATEST(total_members, 1)
    WHERE group_id IN (SELECT id FROM zook_bodylog_groups WHERE app_id = $1) AND completed_user_ids ? $2`, [appId, userId]);
  const userBuddyPairs = "SELECT id FROM zook_bodylog_buddy_pairs WHERE app_id = $1 AND (user_id = $2 OR partner_user_id = $2)";
  await query(`DELETE FROM zook_bodylog_buddy_activities WHERE pair_id IN (${userBuddyPairs})`, [appId, userId]);
  await query(`DELETE FROM zook_bodylog_buddy_encouragements WHERE pair_id IN (${userBuddyPairs})`, [appId, userId]);
  await query(`DELETE FROM zook_bodylog_buddy_pairs WHERE id IN (${userBuddyPairs})`, [appId, userId]);

  const userLedGroups = "SELECT id FROM zook_bodylog_groups WHERE app_id = $1 AND leader_user_id = $2";
  await query(`DELETE FROM zook_bodylog_group_members WHERE group_id IN (${userLedGroups}) OR (group_id IN (SELECT id FROM zook_bodylog_groups WHERE app_id = $1) AND user_id = $2)`, [appId, userId]);
  await query(`DELETE FROM zook_bodylog_group_daily_records WHERE group_id IN (${userLedGroups})`, [appId, userId]);
  await query(`DELETE FROM zook_bodylog_group_activities WHERE group_id IN (${userLedGroups}) OR (group_id IN (SELECT id FROM zook_bodylog_groups WHERE app_id = $1) AND actor_user_id = $2)`, [appId, userId]);
  await query(`DELETE FROM zook_bodylog_groups WHERE id IN (${userLedGroups})`, [appId, userId]);

  await query("DELETE FROM zook_bodylog_challenge_members WHERE app_id = $1 AND challenge_id IN (SELECT challenge_id FROM zook_bodylog_challenge_members WHERE app_id = $1 AND user_id = $2)", [appId, userId]);
  await query("DELETE FROM zook_bodylog_challenges WHERE app_id = $1 AND (creator_user_id = $2 OR id NOT IN (SELECT DISTINCT challenge_id FROM zook_bodylog_challenge_members WHERE app_id = $1))", [appId, userId]);
  await query("DELETE FROM zook_bodylog_invitation_attributions WHERE app_id = $1 AND (inviter_user_id = $2 OR invitee_user_id = $2)", [appId, userId]);
  await query("DELETE FROM zook_bodylog_invitations WHERE app_id = $1 AND inviter_user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_bodylog_leaderboard_entries WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_bodylog_daily_aggregates WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_bodylog_weekly_goal_snapshots WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_bodylog_reports WHERE app_id = $1 AND (reporter_user_id = $2 OR reported_user_id = $2)", [appId, userId]);
  await query("DELETE FROM zook_bodylog_blocks WHERE app_id = $1 AND (blocker_user_id = $2 OR blocked_user_id = $2)", [appId, userId]);
  await query("DELETE FROM zook_bodylog_friendships WHERE app_id = $1 AND (user_id = $2 OR friend_user_id = $2)", [appId, userId]);
  await query("DELETE FROM zook_bodylog_friend_requests WHERE app_id = $1 AND (sender_user_id = $2 OR recipient_user_id = $2)", [appId, userId]);
  await query("DELETE FROM zook_bodylog_profiles WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_user_roles WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_notification_jobs WHERE app_id = $1 AND recipient_user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_analytics_events WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_content_safety_checks WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_ai_novel_conversation_records WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_ai_novel_daily_statistics WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_ai_novel_statistics_snapshots WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("INSERT INTO zook_owner_file_purges(id,app_id,user_id,storage_key) SELECT gen_random_uuid()::text,app_id,owner_user_id,storage_key FROM zook_files WHERE app_id=$1 AND owner_user_id=$2 ON CONFLICT(app_id,user_id,storage_key) DO UPDATE SET next_attempt_at=NOW()",[appId,userId]);
  await query("DELETE FROM zook_files WHERE app_id = $1 AND owner_user_id = $2", [appId, userId]);
  if (appId === "ai_novel") {
    await query("UPDATE zook_ai_novel_promotion_redemptions SET recipient=NULL WHERE recipient=$1", [userId]);
    await query("DELETE FROM zook_ai_novel_invite_redemptions WHERE invitee=$1", [userId]);
    await query("UPDATE zook_ai_novel_invite_redemptions SET inviter=NULL WHERE inviter=$1", [userId]);
    await query("DELETE FROM zook_ai_novel_invite_grants WHERE recipient=$1", [userId]);
    await query("UPDATE zook_ai_novel_invite_grants SET source_user=NULL WHERE source_user=$1", [userId]);
    await query("DELETE FROM zook_ai_novel_invite_codes WHERE user_id=$1", [userId]);
    await query("SELECT id FROM zook_feedback WHERE app_id = $1 AND user_id = $2 ORDER BY id FOR UPDATE", [appId, userId]);
    await query(`INSERT INTO zook_owner_file_purges(id,app_id,user_id,storage_key)
      SELECT gen_random_uuid()::text,app_id,user_id,storage_path FROM zook_feedback_attachments WHERE app_id=$1 AND user_id=$2
      ON CONFLICT(app_id,user_id,storage_key) DO UPDATE SET next_attempt_at=NOW()`, [appId, userId]);
  }
  await query("DELETE FROM zook_feedback_attachments WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_feedback WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_ai_output_reports WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_ai_output_reactions WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_client_log_lines WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_client_log_uploads WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await query("DELETE FROM zook_client_log_upload_tasks WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  if (appId === "lighttick") {
    await query("UPDATE zook_lighttick_local_claims SET user_id=NULL,cloud_id=NULL,payload_hash=NULL,source_payload='{}'::jsonb,deleted=TRUE WHERE app_id=$1 AND user_id=$2",[appId,userId]);
    await query("DELETE FROM zook_lighttick_account_upgrades WHERE app_id = $1 AND (guest_user_id = $2 OR target_user_id = $2)", [appId, userId]);
    for (const tableName of LIGHTTICK_OWNED_TABLES.map(t=>"zook_lighttick_"+t)) {
      await query(`DELETE FROM ${tableName} WHERE app_id = $1 AND user_id = $2`, [appId, userId]);
    }
  }
  if (appId !== "frogsleep") {
    return;
  }
  await query("SELECT id FROM zook_app_users WHERE app_id=$1 AND user_id=$2 FOR UPDATE", [appId,userId]);
  await query(`INSERT INTO zook_frogsleep_personal_sync_state(app_id,user_id,legacy_allowed,deleted) VALUES($1,$2,FALSE,TRUE)
    ON CONFLICT(app_id,user_id) DO UPDATE SET epoch=gen_random_uuid()::text,cursor_secret=gen_random_uuid()::text,sequence=0,legacy_allowed=FALSE,deleted=TRUE`, [appId,userId]);
  await query("DELETE FROM zook_frogsleep_personal_legacy_aliases WHERE app_id=$1 AND user_id=$2", [appId,userId]);
  await query("DELETE FROM zook_frogsleep_personal_versions WHERE app_id=$1 AND user_id=$2", [appId,userId]);
  await query("DELETE FROM zook_frogsleep_personal_receipts WHERE app_id=$1 AND user_id=$2", [appId,userId]);
  await query("DELETE FROM zook_frogsleep_devices WHERE app_id = $1 AND user_id = $2", [appId, userId]);
  await deletePostgresFrogSleepBuddyUserData(query, appId, userId, FROGSLEEP_USER_RUNTIME_TABLES);
  for (const tableName of FROGSLEEP_USER_RUNTIME_TABLES) {
    await query(
      `DELETE FROM ${tableName} WHERE app_id = $1 AND (owner_user_id = $2 OR partner_user_id = $2)`,
      [appId, userId],
    );
  }
}
