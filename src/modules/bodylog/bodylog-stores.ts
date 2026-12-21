import { randomId } from "../../shared/utils.ts";
import { ApplicationError } from "../../shared/errors.ts";
import type {
  BodyLogAdminStore,
  BodyLogBuddyStore,
  BodyLogFeatureFlagStore,
  BodyLogGroupStore,
  BodyLogGrowthStore,
  BodyLogNotificationStore,
  BodyLogSubscriptionStore,
} from "../../infrastructure/bodylog-store-ports.ts";
import type {
  AdminBlock,
  AdminChallenge,
  AdminChallengeDetails,
  AdminChallengeStatistics,
  AdminFeatureFlagAnalytics,
  AdminGrowthPlan,
  AdminGrowthPlanDetails,
  AdminGrowthStatistics,
  AdminNotificationConfig,
  AdminOperationsMetrics,
  AdminOperationsSummary,
  AdminReport,
  AdminReward,
  AdminRewardStatistics,
  AdminScoringConfig,
  AdminSeason,
  AdminSeasonConfig,
  AdminSeasonRanking,
  AdminUserDetails,
  AdminUserProfile,
} from "./bodylog-admin.types.ts";
import type {
  BuddyPairRecord,
  BuddyActivityRecord,
  BuddyEncouragementRecord,
} from "./bodylog-buddy.types.ts";
import type {
  CheckInGroupRecord,
  GroupMemberRecord,
  GroupDailyRecordRecord,
  GroupActivityRecord,
} from "./bodylog-group.types.ts";
import type {
  UserSubscriptionRecord,
  SubscriptionEventRecord,
} from "./bodylog-subscription.types.ts";
import type {
  BodyLogGrowthPlan,
  BodyLogGrowthMission,
  BodyLogGrowthReward,
  CreateGrowthPlanInput,
  CreateGrowthMissionInput,
  CreateGrowthRewardInput,
  UpdateGrowthMissionInput,
  UpdateGrowthPlanInput,
  UpdateGrowthRewardInput,
  BodyLogGrowthDailyAggregate,
  UpsertGrowthDailyAggregateInput,
  ApplyGrowthDailyAggregateResult,
} from "./bodylog-growth.types.ts";
import type {
  NotificationPreferencesRecord,
  UpdateNotificationPreferencesInput,
  PushDeviceRecord,
} from "./bodylog-notification.types.ts";
import { DEFAULT_CATEGORIES } from "./bodylog-notification.types.ts";
import type { FeatureFlagRecord } from "./bodylog-feature-flag.types.ts";

/**
 * In-memory fallback stores for the BodyLog buddy/group/subscription/growth/
 * notification/feature-flag domains. They mirror the SQL semantics of the
 * postgres store modules (ordering, upsert merges, not-found errors) closely
 * enough for unit tests and local development.
 */

const clone = <T>(value: T): T => structuredClone(value);
const cloneList = <T>(values: T[]): T[] => values.map((value) => structuredClone(value));
const byIsoDesc = (key: (record: any) => string) =>
  (a: any, b: any) => String(key(b) ?? "").localeCompare(String(key(a) ?? ""));

export class InMemoryBodyLogBuddyStore implements BodyLogBuddyStore {
  private readonly pairs: BuddyPairRecord[] = [];
  private readonly activities: BuddyActivityRecord[] = [];
  private readonly encouragements: BuddyEncouragementRecord[] = [];

  insertBodyLogBuddyPair(record: BuddyPairRecord): void { this.pairs.push(clone(record)); }
  findBodyLogBuddyPair(pairId: string): BuddyPairRecord | undefined { return this.pairs.find((r) => r.id === pairId) ? clone(this.pairs.find((r) => r.id === pairId)!) : undefined; }
  updateBodyLogBuddyPair(record: BuddyPairRecord): void {
    const index = this.pairs.findIndex((r) => r.id === record.id);
    if (index >= 0) { this.pairs[index] = clone(record); }
  }
  listBodyLogBuddyPairsByUser(appId: string, userId: string): BuddyPairRecord[] {
    return cloneList(this.pairs.filter((r) => r.appId === appId && (r.userId === userId || r.partnerUserId === userId)).sort(byIsoDesc((r) => r.createdAt)));
  }
  listAllBodyLogBuddyPairs(appId: string): BuddyPairRecord[] {
    return cloneList(this.pairs.filter((r) => r.appId === appId).sort(byIsoDesc((r) => r.createdAt)));
  }
  findBodyLogBuddyPairByUsers(appId: string, userId: string, partnerUserId: string): BuddyPairRecord | undefined {
    const found = this.pairs.find((r) => r.appId === appId && r.userId === userId && r.partnerUserId === partnerUserId);
    return found ? clone(found) : undefined;
  }
  insertBodyLogBuddyActivity(record: BuddyActivityRecord): void { this.activities.push(clone(record)); }
  listBodyLogBuddyActivities(pairId: string): BuddyActivityRecord[] {
    return cloneList(this.activities.filter((r) => r.pairId === pairId).sort(byIsoDesc((r) => r.createdAt)));
  }
  insertBodyLogBuddyEncouragement(record: BuddyEncouragementRecord): void { this.encouragements.push(clone(record)); }
  listBodyLogBuddyEncouragements(pairId: string): BuddyEncouragementRecord[] {
    return cloneList(this.encouragements.filter((r) => r.pairId === pairId).sort(byIsoDesc((r) => r.createdAt)));
  }
}

export class InMemoryBodyLogGroupStore implements BodyLogGroupStore {
  private readonly groups: CheckInGroupRecord[] = [];
  private readonly members: GroupMemberRecord[] = [];
  private readonly dailyRecords: GroupDailyRecordRecord[] = [];
  private readonly activities: GroupActivityRecord[] = [];

  listGroupInvitations(appId: string, userId: string): GroupMemberRecord[] {
    return cloneList(this.members.filter(m => m.userId === userId && m.invitationToken &&
      (m.status === "pending" || m.status === "active") && this.groups.some(g => g.id === m.groupId && g.appId === appId))
      .sort((a, b) => b.joinedAt.localeCompare(a.joinedAt)).slice(0, 1001));
  }

  // Synchronous memory-store mutation mirrors the PostgreSQL admission transaction.
  activateGroupMember(record: GroupMemberRecord, token: string, groupLimit: number): "joined" | "alreadyMember" | "full" | "limit" | "invalid" {
    const group = this.groups.find(g => g.id === record.groupId);
    const current = this.members.find(m => m.groupId === record.groupId && m.userId === record.userId);
    if (!group || group.status !== "active") return "invalid";
    if (current?.status === "active") return "alreadyMember";
    const shared = group.invitationToken === token;
    if ((current && current.status !== "pending") || (!shared && current?.invitationToken !== token)) return "invalid";
    const invitedAt = shared ? group.createdAt : current?.joinedAt;
    if (!invitedAt || Date.now() - Date.parse(invitedAt) > 7 * 86400000) return "invalid";
    if (this.members.filter(m => m.groupId === record.groupId && m.status === "active").length >= group.maxMembers) return "full";
    if (this.listCheckInGroupsByUser(group.appId, record.userId).length >= groupLimit) return "limit";
    if (current) this.updateGroupMember(record); else this.insertGroupMember(record);
    return "joined";
  }

  insertCheckInGroup(record: CheckInGroupRecord): void { this.groups.push(clone(record)); }
  findCheckInGroup(groupId: string): CheckInGroupRecord | undefined { return this.cloneGroup(this.groups.find((r) => r.id === groupId)); }
  updateCheckInGroup(record: CheckInGroupRecord): void {
    const index = this.groups.findIndex((r) => r.id === record.id);
    if (index >= 0) { this.groups[index] = clone(record); }
  }
  listCheckInGroupsByUser(appId: string, userId: string): CheckInGroupRecord[] {
    return cloneList(this.groups
      .filter((group) => group.appId === appId && this.members.some((m) => m.groupId === group.id && m.userId === userId && m.status === "active"))
      .sort(byIsoDesc((r) => r.createdAt)));
  }
  listAllCheckInGroups(appId: string): CheckInGroupRecord[] {
    return cloneList(this.groups.filter((r) => r.appId === appId).sort(byIsoDesc((r) => r.createdAt)));
  }
  insertGroupMember(record: GroupMemberRecord): void { this.members.push(clone(record)); }
  findGroupMember(groupId: string, userId: string): GroupMemberRecord | undefined {
    const found = this.members.find((r) => r.groupId === groupId && r.userId === userId);
    return found ? clone(found) : undefined;
  }
  updateGroupMember(record: GroupMemberRecord): void {
    const index = this.members.findIndex((r) => r.id === record.id);
    if (record.status === "pending" && this.members[index]?.status === "active") return;
    if (index >= 0) { this.members[index] = clone(record); }
  }
  listGroupMembers(groupId: string): GroupMemberRecord[] {
    return cloneList(this.members.filter((r) => r.groupId === groupId).sort((a, b) => a.joinedAt.localeCompare(b.joinedAt)));
  }
  listGroupMembersByGroupIds(groupIds: string[]): Map<string, GroupMemberRecord[]> {
    const result = new Map<string, GroupMemberRecord[]>();
    for (const groupId of groupIds) {
      const members = this.members
        .filter((r) => r.groupId === groupId)
        .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));
      result.set(groupId, cloneList(members));
    }
    return result;
  }
  insertGroupDailyRecord(record: GroupDailyRecordRecord): void { this.dailyRecords.push(clone(record)); }
  findGroupDailyRecord(groupId: string, date: string): GroupDailyRecordRecord | undefined {
    const found = this.dailyRecords.find((r) => r.groupId === groupId && r.date === date);
    return found ? clone(found) : undefined;
  }
  updateGroupDailyRecord(record: GroupDailyRecordRecord): void {
    const index = this.dailyRecords.findIndex((r) => r.id === record.id);
    if (index >= 0) { this.dailyRecords[index] = clone(record); }
  }
  listGroupDailyRecordsSince(groupId: string, date: string): GroupDailyRecordRecord[] {
    return cloneList(this.dailyRecords.filter((r) => r.groupId === groupId && r.date >= date).sort(byIsoDesc((r) => r.date)));
  }
  insertGroupActivity(record: GroupActivityRecord): void { this.activities.push(clone(record)); }
  listGroupActivities(groupId: string, limit = 50): GroupActivityRecord[] {
    return cloneList(this.activities.filter((r) => r.groupId === groupId).sort(byIsoDesc((r) => r.createdAt)).slice(0, limit));
  }

  private cloneGroup(record: CheckInGroupRecord | undefined): CheckInGroupRecord | undefined {
    return record ? clone(record) : undefined;
  }
}

export class InMemoryBodyLogSubscriptionStore implements BodyLogSubscriptionStore {
  private readonly subscriptions: UserSubscriptionRecord[] = [];
  private readonly events: SubscriptionEventRecord[] = [];

  findActiveUserSubscription(appId: string, userId: string): UserSubscriptionRecord | null {
    const now = new Date().toISOString();
    const active = this.subscriptions
      .filter((r) => r.appId === appId && r.userId === userId && r.expiresAt > now)
      .sort((a, b) => b.tier.localeCompare(a.tier) || b.expiresAt.localeCompare(a.expiresAt));
    return active[0] ? clone(active[0]) : null;
  }
  upsertUserSubscription(record: UserSubscriptionRecord): void {
    const owner = record.originalTransactionId
      ? this.subscriptions.find((r) => r.originalTransactionId === record.originalTransactionId)
      : undefined;
    if (owner && (owner.appId !== record.appId || owner.userId !== record.userId)) {
      throw new ApplicationError(409, "BODYLOG_PURCHASE_ALREADY_CLAIMED", "This store purchase is linked to another BodyLog account.");
    }
    if (owner) {
      const stale = record.originalTransactionId?.startsWith("ios:")
        ? record.expiresAt > owner.expiresAt
        : record.updatedAt < owner.updatedAt || (record.updatedAt === owner.updatedAt && record.expiresAt > owner.expiresAt);
      if (owner.startedAt > record.startedAt || (owner.startedAt === record.startedAt && stale)) {
        throw new ApplicationError(400, "BODYLOG_PURCHASE_INVALID", "A more recent purchase check is already recorded.");
      }
      if (owner.startedAt === record.startedAt && owner.updatedAt > record.updatedAt) {
        record = { ...record, updatedAt: owner.updatedAt };
      }
    }
    const index = this.subscriptions.findIndex((r) => r.id === record.id);
    if (index >= 0) { this.subscriptions[index] = clone(record); } else { this.subscriptions.push(clone(record)); }
  }
  insertSubscriptionEvent(record: SubscriptionEventRecord): void {
    if (!this.events.some((event) => event.id === record.id)) this.events.push(clone(record));
  }
}

export class InMemoryBodyLogGrowthStore implements BodyLogGrowthStore {
  private readonly plans: BodyLogGrowthPlan[] = [];
  private readonly missions: BodyLogGrowthMission[] = [];
  private readonly rewards: BodyLogGrowthReward[] = [];
  private readonly dailyAggregates: BodyLogGrowthDailyAggregate[] = [];

  applyGrowthDailyAggregate(planId: string, day: number, input: UpsertGrowthDailyAggregateInput, completed: boolean, completedAt: string): ApplyGrowthDailyAggregateResult {
    const plan = this.plans.find((item) => item.id === planId);
    const mission = this.missions.find((item) => item.planId === planId && item.day === day && item.type === "localGoal");
    if (!plan || !["active", "completed"].includes(plan.status) || !mission) return { aggregate: null, locked: false };
    if (mission.completed !== completed && this.rewards.some((reward) => reward.planId === planId && reward.claimed)) return { aggregate: null, locked: true };
    const index = this.dailyAggregates.findIndex((item) => item.userId === input.userId && item.localDate === input.localDate);
    const record = { ...input, updatedAt: new Date().toISOString() };
    if (index < 0) this.dailyAggregates.push(clone(record));
    else this.dailyAggregates[index] = clone(record);
    mission.completed = completed;
    mission.completedAt = completed ? completedAt : null;
    const completedMissions = this.missions.filter((item) => item.planId === planId && item.completed).length;
    plan.completedMissions = completedMissions;
    plan.status = completedMissions === plan.totalMissions ? "completed" : "active";
    plan.updatedAt = new Date().toISOString();
    return { aggregate: clone(record), locked: false };
  }

  createGrowthPlan(input: CreateGrowthPlanInput): BodyLogGrowthPlan {
    const now = new Date().toISOString();
    const record: BodyLogGrowthPlan = { id: randomId("growth_plan"), createdAt: now, updatedAt: now, ...input };
    this.plans.push(clone(record));
    return record;
  }
  findGrowthPlanById(planId: string): BodyLogGrowthPlan | null { return this.cloneFound(this.plans.find((r) => r.id === planId)); }
  findLatestGrowthPlan(userId: string): BodyLogGrowthPlan | null {
    return this.cloneFound(this.plans.filter(r => r.userId === userId).sort(byIsoDesc(r => r.createdAt))[0]);
  }
  findActiveGrowthPlan(userId: string): BodyLogGrowthPlan | null {
    const active = this.plans.filter((r) => r.userId === userId && r.status === "active").sort(byIsoDesc((r) => r.createdAt));
    return this.cloneFound(active[0]);
  }
  updateGrowthPlan(planId: string, input: UpdateGrowthPlanInput): BodyLogGrowthPlan {
    const existing = this.plans.find((r) => r.id === planId);
    if (!existing) { throw new Error(`Growth plan ${planId} not found`); }
    const updated: BodyLogGrowthPlan = { ...existing, ...clone(input), updatedAt: new Date().toISOString() };
    this.plans[this.plans.indexOf(existing)] = clone(updated);
    return updated;
  }
  incrementGrowthPlanCompletedMissions(planId: string): void {
    const existing = this.plans.find((r) => r.id === planId);
    if (existing) {
      this.plans[this.plans.indexOf(existing)] = { ...existing, completedMissions: existing.completedMissions + 1, updatedAt: new Date().toISOString() };
    }
  }
  createGrowthMission(input: CreateGrowthMissionInput): BodyLogGrowthMission {
    const record: BodyLogGrowthMission = { id: randomId("growth_mission"), completedAt: null, createdAt: new Date().toISOString(), ...input };
    this.missions.push(clone(record));
    return record;
  }
  findGrowthMissionById(missionId: string): BodyLogGrowthMission | null { return this.cloneFound(this.missions.find((r) => r.id === missionId)); }
  findGrowthMissionsByPlanId(planId: string): BodyLogGrowthMission[] {
    return cloneList(this.missions.filter((r) => r.planId === planId).sort((a, b) => a.day - b.day || a.type.localeCompare(b.type)));
  }
  updateGrowthMission(missionId: string, input: UpdateGrowthMissionInput): BodyLogGrowthMission {
    const existing = this.missions.find((r) => r.id === missionId);
    if (!existing) { throw new Error(`Growth mission ${missionId} not found`); }
    const updated: BodyLogGrowthMission = { ...existing, ...clone(input) };
    this.missions[this.missions.indexOf(existing)] = clone(updated);
    return updated;
  }
  completeGrowthMission(missionId: string, completedAt: string): BodyLogGrowthMission | null {
    const existing = this.missions.find((r) => r.id === missionId);
    if (!existing || existing.completed) return null;
    const updated = { ...existing, completed: true, completedAt };
    this.missions[this.missions.indexOf(existing)] = clone(updated);
    this.incrementGrowthPlanCompletedMissions(existing.planId);
    return updated;
  }
  createGrowthReward(input: CreateGrowthRewardInput): BodyLogGrowthReward {
    const record: BodyLogGrowthReward = { id: randomId("growth_reward"), claimedAt: null, createdAt: new Date().toISOString(), ...input };
    this.rewards.push(clone(record));
    return record;
  }
  findGrowthRewardById(rewardId: string): BodyLogGrowthReward | null { return this.cloneFound(this.rewards.find((r) => r.id === rewardId)); }
  findGrowthRewardsByPlanId(planId: string): BodyLogGrowthReward[] {
    return cloneList(this.rewards.filter((r) => r.planId === planId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  }
  updateGrowthReward(rewardId: string, input: UpdateGrowthRewardInput): BodyLogGrowthReward {
    const existing = this.rewards.find((r) => r.id === rewardId);
    if (!existing) { throw new Error(`Growth reward ${rewardId} not found`); }
    const updated: BodyLogGrowthReward = { ...existing, ...clone(input) };
    this.rewards[this.rewards.indexOf(existing)] = clone(updated);
    return updated;
  }
  claimGrowthReward(rewardId: string, claimedAt: string): BodyLogGrowthReward | null {
    const existing = this.rewards.find((r) => r.id === rewardId);
    if (!existing) return null;
    if (existing.claimed) return clone(existing);
    const updated = { ...existing, claimed: true, claimedAt };
    this.rewards[this.rewards.indexOf(existing)] = clone(updated);
    return updated;
  }

  private cloneFound<T>(found: T | undefined): T | null { return found ? clone(found) : null; }
}

export class InMemoryBodyLogNotificationStore implements BodyLogNotificationStore {
  private readonly preferences = new Map<string, NotificationPreferencesRecord>();
  private readonly devices: PushDeviceRecord[] = [];

  findBodyLogNotificationPreferences(userId: string): NotificationPreferencesRecord | null {
    const preference = this.preferences.get(userId);
    return preference ? clone(preference) : null;
  }
  upsertBodyLogNotificationPreferences(
    userId: string,
    input: UpdateNotificationPreferencesInput,
  ): NotificationPreferencesRecord {
    const existing = this.preferences.get(userId);
    const now = new Date().toISOString();
    const record: NotificationPreferencesRecord = {
      id: existing?.id ?? randomId("bodylog_notification_preferences"),
      userId,
      enabledCategories: input.enabledCategories ?? existing?.enabledCategories ?? [...DEFAULT_CATEGORIES],
      quietHoursEnabled: input.quietHours?.isEnabled ?? existing?.quietHoursEnabled ?? false,
      quietHoursStart: input.quietHours?.startHour ?? existing?.quietHoursStart ?? 22,
      quietHoursEnd: input.quietHours?.endHour ?? existing?.quietHoursEnd ?? 7,
      mergeRequests: input.mergeRequests ?? existing?.mergeRequests ?? true,
      leaderboardRankPush: input.leaderboardRankPush ?? existing?.leaderboardRankPush ?? false,
      marketingConsent: input.marketingConsent ?? existing?.marketingConsent ?? false,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.preferences.set(userId, clone(record));
    return record;
  }
  upsertBodyLogPushDevice(userId: string, deviceToken: string, platform: "ios" | "android", name: string): PushDeviceRecord {
    const now = new Date().toISOString();
    const existing = this.devices.find((r) => r.deviceToken === deviceToken);
    if (existing) {
      const updated: PushDeviceRecord = { ...existing, userId, platform, name, lastSeenAt: now };
      this.devices[this.devices.indexOf(existing)] = clone(updated);
      return updated;
    }
    const record: PushDeviceRecord = { id: randomId("bodylog_push_device"), userId, deviceToken, platform, name, lastSeenAt: now, createdAt: now };
    this.devices.push(clone(record));
    return record;
  }
  listBodyLogPushDevices(userId: string): PushDeviceRecord[] {
    return cloneList(this.devices.filter((r) => r.userId === userId).sort(byIsoDesc((r) => r.lastSeenAt)));
  }
  findBodyLogPushDevice(deviceId: string): PushDeviceRecord | null {
    const found = this.devices.find((r) => r.id === deviceId);
    return found ? clone(found) : null;
  }
  deleteBodyLogPushDevice(deviceId: string): void {
    const index = this.devices.findIndex((r) => r.id === deviceId);
    if (index >= 0) { this.devices.splice(index, 1); }
  }
}

export class InMemoryBodyLogFeatureFlagStore implements BodyLogFeatureFlagStore {
  private readonly flags: FeatureFlagRecord[] = ['accountSocial', 'growth', 'friends', 'competition', 'challengeCreation'].map(key => ({
    id: `bodylog_flag_${key}`, key, enabled: false, description: null,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }));

  listBodyLogFeatureFlags(): FeatureFlagRecord[] {
    return cloneList([...this.flags].sort((a, b) => a.key.localeCompare(b.key)));
  }
  findBodyLogFeatureFlag(key: string): FeatureFlagRecord | null {
    const found = this.flags.find((r) => r.key === key);
    return found ? clone(found) : null;
  }
  updateBodyLogFeatureFlag(key: string, enabled: boolean): FeatureFlagRecord {
    const existing = this.flags.find((r) => r.key === key);
    if (!existing) { throw new Error(`feature flag not found: ${key}`); }
    const updated: FeatureFlagRecord = { ...existing, enabled, updatedAt: new Date().toISOString() };
    this.flags[this.flags.indexOf(existing)] = clone(updated);
    return updated;
  }
}

/**
 * In-memory admin store returns empty/zero data for testing.
 * Admin queries are read-only aggregates; the Postgres implementation
 * provides real data.
 */
export class InMemoryBodyLogAdminStore implements BodyLogAdminStore {
  getOperationsSummary(): AdminOperationsSummary {
    return { overview: { totalUsers: 0, totalBuddyPairs: 0, totalGroups: 0, totalChallenges: 0, activeGrowthPlans: 0 }, subscriptions: { totalActive: 0, byTier: {} }, generatedAt: new Date().toISOString() };
  }
  getOperationsMetrics(_appId: string, periodDays: number): AdminOperationsMetrics {
    return { period: periodDays === 7 ? "7d" : periodDays === 30 ? "30d" : "90d", newUsers: 0, activeUsers: 0, buddyCheckins: 0, groupCheckins: 0, challengesCompleted: 0, growthMissionsCompleted: 0, newSubscriptions: 0 };
  }
  listUserProfiles(): { users: AdminUserProfile[]; total: number } { return { users: [], total: 0 }; }
  listReportsPaginated(): { reports: AdminReport[]; total: number } { return { reports: [], total: 0 }; }
  listBlocksPaginated(): { blocks: AdminBlock[]; total: number } { return { blocks: [], total: 0 }; }
  deleteBlock(): void { /* no-op */ }
  listSeasons(): { seasons: AdminSeason[]; total: number } { return { seasons: [], total: 0 }; }
  listSeasonRankings(): { rankings: AdminSeasonRanking[]; total: number } { return { rankings: [], total: 0 }; }
  removeSeasonEntry(): void { /* no-op */ }
  listChallengesPaginated(): { challenges: AdminChallenge[]; total: number } { return { challenges: [], total: 0 }; }
  getChallengeStatistics(): AdminChallengeStatistics { return { totalChallenges: 0, activeChallenges: 0, completedChallenges: 0, avgMembersPerChallenge: 0 }; }
  listGrowthPlansPaginated(): { plans: AdminGrowthPlan[]; total: number } { return { plans: [], total: 0 }; }
  getGrowthStatistics(): AdminGrowthStatistics { return { totalPlans: 0, activePlans: 0, completedPlans: 0, avgCompletionRate: 0 }; }
  listRewardsPaginated(): { rewards: AdminReward[]; total: number } { return { rewards: [], total: 0 }; }
  getRewardStatistics(): AdminRewardStatistics { return { totalRewards: 0, claimedRewards: 0, claimRate: 0 }; }
  getFeatureFlagAnalytics(): AdminFeatureFlagAnalytics[] { return []; }
  getUserDetails(): AdminUserDetails | null { return null; }
  updateUserStatus(): void { /* no-op */ }
  resetUserData(): void { /* no-op */ }
  resolveReport(): void { /* no-op */ }
  getChallengeDetails(): AdminChallengeDetails | null { return null; }
  getGrowthPlanDetails(): AdminGrowthPlanDetails | null { return null; }
  manualIssueReward(input: { planId: string; userId: string; type: string; value: string }): AdminReward {
    return { rewardId: "reward_" + Date.now(), planId: input.planId, userId: input.userId, type: input.type, value: input.value, claimed: false, claimedAt: null, createdAt: new Date().toISOString() };
  }
  getNotificationConfig(): AdminNotificationConfig {
    return { pushDeliveryEnabled: true, defaultQuietHours: { isEnabled: false, startHour: 22, endHour: 8 } };
  }
  updateNotificationConfig(): void { /* no-op */ }
  getScoringConfig(): AdminScoringConfig {
    return { buddyCheckinBaseScore: 10, buddyEncouragementScore: 2, groupCheckinBaseScore: 15, challengeCompletionBonus: 50, growthMissionScore: 5 };
  }
  updateScoringConfig(): void { /* no-op */ }
  getSeasonConfig(): AdminSeasonConfig {
    return { defaultDurationDays: 7, maxParticipantsPerSeason: 1000, allowAnonymousLeaderboard: false, autoCloseSeasons: true };
  }
  updateSeasonConfig(): void { /* no-op */ }
}
